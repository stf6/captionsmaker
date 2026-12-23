// Hardware-Decoder-Safe Video Pool (Fixed Reusable Slots for 60+ Clips on Android & Desktop)
// Fixes:
// 1. Mounts hidden <video> elements INSIDE .stage-wrap behind the opaque #previewCanvas at
//    opacity: 1 and 64x64px so Android Chrome's compositor NEVER culls hardware texture uploads.
// 2. Reuses fixed <video> elements (1 for import, 2 for preview, 1 for export) instead of
//    creating 15–60 elements per session, avoiding Android MediaCodec native binder exhaustion.
// 3. Per-slot cancellation tokens prevent standby pre-cue from ever pausing or overwriting
//    an active playing slot.
// 4. Waits properly for requestVideoFrameCallback on clip cuts so frames aren't drawn black/stale.

let poolHost = null;

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

export function describeMediaError(videoEl) {
  const err = videoEl?.error;
  if (!err) return 'Unknown decode error';
  switch (err.code) {
    case 1:
      return 'Aborted (MEDIA_ERR_ABORTED)';
    case 2:
      return 'Read/network error (MEDIA_ERR_NETWORK)';
    case 3:
      return 'Decode error (MEDIA_ERR_DECODE)';
    case 4:
      return 'Unsupported codec/format (MEDIA_ERR_SRC_NOT_SUPPORTED)';
    default:
      return err.message || `MediaError #${err.code}`;
  }
}

function ensurePoolHost() {
  if (poolHost && document.body.contains(poolHost)) return poolHost;
  poolHost = document.createElement('div');
  poolHost.id = 'videoPoolHost';
  poolHost.setAttribute('aria-hidden', 'true');

  // Mount behind #previewCanvas inside .stage-wrap with full opacity: 1 so mobile GPU compositors
  // treat every <video> as visible and always upload decoded frames for canvas.drawImage().
  const stageWrap = document.querySelector('.stage-wrap');
  if (stageWrap) {
    Object.assign(poolHost.style, {
      position: 'absolute',
      left: '50%',
      top: '50%',
      transform: 'translate(-50%, -50%)',
      width: '64px',
      height: '64px',
      opacity: '1',
      pointerEvents: 'none',
      overflow: 'hidden',
      zIndex: '0',
    });
    stageWrap.insertBefore(poolHost, stageWrap.firstChild);
  } else {
    Object.assign(poolHost.style, {
      position: 'fixed',
      left: '0',
      bottom: '0',
      width: '64px',
      height: '64px',
      opacity: '0.05',
      pointerEvents: 'none',
      overflow: 'hidden',
      zIndex: '1',
    });
    document.body.appendChild(poolHost);
  }
  return poolHost;
}

export function createManagedVideo() {
  const host = ensurePoolHost();
  const v = document.createElement('video');
  v.muted = true;
  v.defaultMuted = true;
  v.playsInline = true;
  v.setAttribute('muted', '');
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.preload = 'auto';
  Object.assign(v.style, {
    width: '64px',
    height: '64px',
    position: 'absolute',
    left: '0',
    top: '0',
    opacity: '1',
  });
  host.appendChild(v);
  return v;
}

export function releaseVideo(videoEl) {
  if (!videoEl) return;
  try {
    videoEl.pause();
    videoEl.muted = true;
    videoEl.removeAttribute('src');
    videoEl.srcObject = null;
    videoEl.load();
  } catch {
    // ignore cleanup errors
  }
  videoEl.dataset.clipUrl = '';
}

export function destroyManagedVideo(videoEl) {
  if (!videoEl) return;
  releaseVideo(videoEl);
  if (videoEl.parentNode) {
    videoEl.parentNode.removeChild(videoEl);
  }
}

export function waitForVideoData(videoEl, timeoutMs = 10000) {
  if (!videoEl) return Promise.reject(new Error('Missing video element'));
  if (videoEl.error) return Promise.reject(new Error(describeMediaError(videoEl)));
  if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      videoEl.removeEventListener('loadeddata', onReady);
      videoEl.removeEventListener('canplay', onReady);
      videoEl.removeEventListener('canplaythrough', onReady);
      videoEl.removeEventListener('loadedmetadata', onMeta);
      videoEl.removeEventListener('error', onError);
      clearTimeout(timer);
    };

    const onMeta = () => {
      if (settled) return;
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        settled = true;
        cleanup();
        resolve();
      }
    };

    const onReady = () => {
      if (settled) return;
      if (videoEl.readyState >= 2) {
        if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
          settled = true;
          cleanup();
          resolve();
        } else {
          // Audio decoded but video track has 0x0 dimensions (unsupported video codec like HEVC/10-bit)
          settled = true;
          cleanup();
          reject(new Error('No decodable video track (0×0 — likely unsupported codec like HEVC/HDR)'));
        }
      }
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(describeMediaError(videoEl)));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
        resolve();
      } else if (videoEl.readyState >= 1 && videoEl.videoWidth === 0) {
        reject(new Error('Unsupported video codec (audio only / 0×0 video)'));
      } else {
        reject(new Error('Timed out waiting for video frame data'));
      }
    }, timeoutMs);

    videoEl.addEventListener('loadedmetadata', onMeta);
    videoEl.addEventListener('loadeddata', onReady);
    videoEl.addEventListener('canplay', onReady);
    videoEl.addEventListener('canplaythrough', onReady);
    videoEl.addEventListener('error', onError, { once: true });
  });
}

// Wake up mobile hardware decoder surface safely (only call on single-owner videos, never standby slots)
export async function primeVideoDecoder(videoEl) {
  if (!videoEl || videoEl.error) return;
  const wasMuted = videoEl.muted;
  videoEl.muted = true;
  try {
    const waitOneFrame =
      typeof videoEl.requestVideoFrameCallback === 'function'
        ? new Promise((resolve) => {
            let done = false;
            const finish = () => {
              if (!done) {
                done = true;
                resolve();
              }
            };
            const t = setTimeout(finish, 300);
            videoEl.requestVideoFrameCallback(() => {
              clearTimeout(t);
              finish();
            });
          })
        : sleep(100);

    const playPromise = videoEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      await playPromise.catch(() => {});
    }
    await waitOneFrame;
  } catch {
    // Autoplay blocked or not needed
  } finally {
    try {
      videoEl.pause();
    } catch {
      // ignore
    }
    videoEl.muted = wasMuted;
  }
}

export async function loadUrlIntoVideo(videoEl, url, timeoutMs = 10000) {
  if (!videoEl || !url) throw new Error('Invalid video URL');
  if (
    !videoEl.error &&
    videoEl.dataset.clipUrl === url &&
    videoEl.readyState >= 2 &&
    videoEl.videoWidth > 0 &&
    videoEl.videoHeight > 0
  ) {
    return;
  }

  // Cleanly reset previous source before binding the next URL
  if (videoEl.dataset.clipUrl && videoEl.dataset.clipUrl !== url) {
    releaseVideo(videoEl);
    await sleep(30);
  } else {
    videoEl.pause();
  }

  videoEl.dataset.clipUrl = url;
  videoEl.src = url;
  videoEl.load();
  await waitForVideoData(videoEl, timeoutMs);
}

// Frame-accurate seek waiting for BOTH 'seeked' and the presented decoded video frame.
// postSeekWaitMs controls how long we wait for rVFC after 'seeked' (higher on hard clip cuts
// so mobile hardware decoders never return a black/stale frame early).
export function seekVideoElement(
  videoEl,
  targetTime,
  { forceWait = false, waitFrame = true, timeoutMs = 2800, postSeekWaitMs = 180 } = {}
) {
  return new Promise((resolve) => {
    if (!videoEl || videoEl.error || !Number.isFinite(videoEl.duration)) {
      resolve(false);
      return;
    }

    const maxT = Math.max(0, videoEl.duration - 0.04);
    const clamped = Math.min(Math.max(0, targetTime), maxT);

    if (
      !forceWait &&
      Math.abs(videoEl.currentTime - clamped) < 0.004 &&
      !videoEl.seeking &&
      videoEl.readyState >= 2 &&
      videoEl.videoWidth > 0
    ) {
      resolve(true);
      return;
    }

    let settled = false;
    let rvfcId = null;
    let postSeekTimer = null;

    const cleanup = () => {
      videoEl.removeEventListener('seeked', onSeeked);
      videoEl.removeEventListener('error', onFail);
      clearTimeout(hardTimer);
      clearTimeout(postSeekTimer);
      if (rvfcId !== null && typeof videoEl.cancelVideoFrameCallback === 'function') {
        try {
          videoEl.cancelVideoFrameCallback(rvfcId);
        } catch {
          // ignore
        }
      }
    };

    const finish = (ok) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(ok);
    };

    let seekedFired = false;
    let frameReady = !waitFrame;

    const tryFinish = () => {
      if (seekedFired && frameReady) {
        finish(true);
      }
    };

    const onSeeked = () => {
      seekedFired = true;
      if (frameReady) {
        finish(true);
      } else {
        // Wait for rVFC to deliver the newly decoded GPU texture, but don't hang forever
        // if two adjacent timestamps decode to the exact same source video frame.
        postSeekTimer = setTimeout(() => {
          requestAnimationFrame(() => finish(true));
        }, postSeekWaitMs);
      }
    };

    const onFail = () => finish(false);
    const hardTimer = setTimeout(() => finish(false), timeoutMs);

    videoEl.addEventListener('seeked', onSeeked, { once: true });
    videoEl.addEventListener('error', onFail, { once: true });

    if (waitFrame && typeof videoEl.requestVideoFrameCallback === 'function') {
      rvfcId = videoEl.requestVideoFrameCallback(() => {
        rvfcId = null;
        frameReady = true;
        tryFinish();
      });
    } else {
      frameReady = true;
    }

    try {
      const samePos = !videoEl.seeking && Math.abs(videoEl.currentTime - clamped) < 0.002;
      videoEl.currentTime = clamped;
      if (samePos && !videoEl.seeking && videoEl.readyState >= 2) {
        seekedFired = true;
        postSeekTimer = setTimeout(() => requestAnimationFrame(() => finish(true)), 30);
      }
    } catch {
      finish(false);
    }
  });
}

// Fast 16x16 pixel probe to verify a video frame actually rendered non-black pixels to canvas
let sampleCanvas = null;
let sampleCtx = null;

export function isVideoFrameBlank(videoEl) {
  if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
    return true;
  }
  try {
    if (!sampleCanvas) {
      sampleCanvas = document.createElement('canvas');
      sampleCanvas.width = 16;
      sampleCanvas.height = 16;
      sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });
    }
    sampleCtx.clearRect(0, 0, 16, 16);
    sampleCtx.drawImage(videoEl, 0, 0, 16, 16);
    const data = sampleCtx.getImageData(0, 0, 16, 16).data;
    let total = 0;
    let opaque = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] > 0) opaque += 1;
      total += data[i] + data[i + 1] + data[i + 2];
    }
    if (opaque === 0) return true;
    const avg = total / (256 * 3);
    return avg < 1.2;
  } catch {
    return false;
  }
}

function captureThumbFromVideo(videoEl) {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 128;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, c.width, c.height);

  const vw = videoEl.videoWidth || 0;
  const vh = videoEl.videoHeight || 0;
  if (!vw || !vh) {
    return { thumbUrl: '', isBlank: true };
  }

  const targetRatio = c.width / c.height;
  const ratio = vw / vh;
  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;

  if (ratio > targetRatio) {
    sw = vh * targetRatio;
    sx = (vw - sw) / 2;
  } else {
    sh = vw / targetRatio;
    sy = (vh - sh) / 2;
  }

  ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return {
    thumbUrl: c.toDataURL('image/jpeg', 0.72),
    isBlank: isVideoFrameBlank(videoEl),
  };
}

// Single REUSABLE probe decoder — never leaks 15–60 native MediaCodec instances on Android
let probeVideo = null;

function getProbeVideo() {
  if (!probeVideo || !document.body.contains(probeVideo)) {
    probeVideo = createManagedVideo();
  }
  return probeVideo;
}

export function releaseProbeVideo() {
  if (probeVideo) {
    releaseVideo(probeVideo);
  }
}

export async function probeVideoClip(url) {
  const v = getProbeVideo();
  try {
    await loadUrlIntoVideo(v, url, 10000);
    const duration = Math.max(0.2, Number.isFinite(v.duration) ? v.duration : 1.0);
    const width = v.videoWidth || 0;
    const height = v.videoHeight || 0;

    if (!width || !height) {
      throw new Error('Zero video dimensions (unsupported video codec)');
    }

    // Try 0.25s first, then 25% and 50% of duration if clip opens with black fade-in
    const sampleTimes = [
      Math.min(0.25, duration * 0.15),
      Math.min(duration * 0.25, Math.max(1.2, duration * 0.25)),
      duration * 0.5,
    ];

    let capture = { thumbUrl: '', isBlank: true };
    for (let i = 0; i < sampleTimes.length; i++) {
      await seekVideoElement(v, sampleTimes[i], {
        forceWait: true,
        waitFrame: true,
        timeoutMs: 2500,
        postSeekWaitMs: 320,
      });
      capture = captureThumbFromVideo(v);
      if (!capture.isBlank) break;
      if (i === 0) {
        await primeVideoDecoder(v);
        capture = captureThumbFromVideo(v);
        if (!capture.isBlank) break;
      }
    }

    return {
      duration,
      width,
      height,
      thumbUrl: capture.thumbUrl,
      decodeWarning: capture.isBlank
        ? 'Blank frame (may be 10-bit HDR/HEVC or dark footage)'
        : '',
    };
  } finally {
    releaseVideo(v);
    await sleep(60);
  }
}

// ---------- Fixed 2-Slot Ping-Pong Preview Pool with Strict Cancellation Tokens ----------
const previewSlots = [null, null];
const slotTokens = [0, 0];
let activeSlotIndex = 0;

function ensureSlot(index) {
  if (!previewSlots[index] || !document.body.contains(previewSlots[index])) {
    previewSlots[index] = createManagedVideo();
  }
  return previewSlots[index];
}

export function getActiveSlotIndex() {
  return activeSlotIndex;
}

export function getStandbySlotIndex() {
  return 1 - activeSlotIndex;
}

export function getPreviewSlotVideo(index) {
  return ensureSlot(index);
}

export function getActivePreviewVideo() {
  return ensureSlot(activeSlotIndex);
}

export function getStandbyPreviewVideo() {
  return ensureSlot(1 - activeSlotIndex);
}

export function cancelSlotJobs(index) {
  slotTokens[index] += 1;
  return slotTokens[index];
}

export function isSlotTokenCurrent(index, token) {
  return slotTokens[index] === token;
}

export function swapPreviewSlots() {
  const prevIdx = activeSlotIndex;
  cancelSlotJobs(prevIdx);
  const prev = previewSlots[prevIdx];
  if (prev) {
    prev.pause();
    prev.muted = true;
  }
  activeSlotIndex = 1 - activeSlotIndex;
  cancelSlotJobs(activeSlotIndex);
  return ensureSlot(activeSlotIndex);
}

export function pauseAllPreviewVideos() {
  cancelSlotJobs(0);
  cancelSlotJobs(1);
  previewSlots.forEach((v) => {
    if (v) {
      v.pause();
      v.muted = true;
    }
  });
}

export function releaseAllPreviewVideos() {
  cancelSlotJobs(0);
  cancelSlotJobs(1);
  previewSlots.forEach((v) => releaseVideo(v));
  releaseProbeVideo();
}
