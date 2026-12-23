// Hardware-Decoder-Safe Video Pool (v6 — Built for 60+ Clips on Android & Desktop)
// Root-cause fix for random MEDIA_ERR_SRC_NOT_SUPPORTED failures on valid MP4 clips:
// - NEVER call `removeAttribute('src'); load();` on a <video> element that will be reused!
//   Chromium queues an asynchronous MEDIA_ERR_SRC_NOT_SUPPORTED event from an empty load(),
//   which can fire AFTER the next clip's src is set and randomly kill valid clips.
// - To switch clips on a live element, overwrite `src = nextUrl; load();` directly.
// - To release a hardware decoder, call `discardManagedVideo(v)` which permanently removes
//   and discards that element so its async cleanup events can never affect anything else.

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
  v._loadSeq = 0;
  v._discarded = false;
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

// Permanently releases and discards a <video> element — NEVER reuse a discarded element!
export function destroyManagedVideo(videoEl) {
  if (!videoEl || videoEl._discarded) return;
  videoEl._discarded = true;
  videoEl._loadSeq = (videoEl._loadSeq || 0) + 1;
  videoEl.dataset.clipUrl = '';
  try {
    videoEl.pause();
    videoEl.muted = true;
    videoEl.removeAttribute('src');
    videoEl.srcObject = null;
    videoEl.load();
  } catch {
    // ignore cleanup errors
  }
  if (videoEl.parentNode) {
    videoEl.parentNode.removeChild(videoEl);
  }
}

export function waitForVideoData(videoEl, expectedSeq, expectedUrl, timeoutMs = 10000) {
  if (!videoEl || videoEl._discarded) return Promise.reject(new Error('Video element discarded'));
  if (videoEl._loadSeq !== expectedSeq) return Promise.reject(new Error('Superseded'));

  if (
    !videoEl.error &&
    videoEl.dataset.clipUrl === expectedUrl &&
    videoEl.getAttribute('src') === expectedUrl &&
    videoEl.readyState >= 2 &&
    videoEl.videoWidth > 0 &&
    videoEl.videoHeight > 0
  ) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let zeroDimGraceTimer = null;

    const cleanup = () => {
      videoEl.removeEventListener('loadedmetadata', checkReady);
      videoEl.removeEventListener('loadeddata', checkReady);
      videoEl.removeEventListener('canplay', checkReady);
      videoEl.removeEventListener('canplaythrough', checkReady);
      videoEl.removeEventListener('resize', checkReady);
      videoEl.removeEventListener('error', onError);
      clearTimeout(timer);
      clearTimeout(zeroDimGraceTimer);
    };

    const succeed = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    const fail = (msg) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error(msg));
    };

    const checkReady = () => {
      if (settled) return;
      if (videoEl._discarded || videoEl._loadSeq !== expectedSeq) {
        fail('Superseded');
        return;
      }
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        succeed();
        return;
      }
      if (videoEl.readyState >= 3 && videoEl.videoWidth === 0 && !zeroDimGraceTimer) {
        zeroDimGraceTimer = setTimeout(() => {
          if (settled) return;
          if (videoEl._discarded || videoEl._loadSeq !== expectedSeq) {
            fail('Superseded');
          } else if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
            succeed();
          } else {
            fail('No decodable video track (0×0 — likely HEVC/H.265 or unsupported codec)');
          }
        }, 700);
      }
    };

    const onError = () => {
      if (settled) return;
      if (
        videoEl._discarded ||
        videoEl._loadSeq !== expectedSeq ||
        videoEl.getAttribute('src') !== expectedUrl ||
        !videoEl.error
      ) {
        return;
      }
      fail(describeMediaError(videoEl));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      if (videoEl._discarded || videoEl._loadSeq !== expectedSeq) {
        fail('Superseded');
        return;
      }
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        succeed();
      } else if (videoEl.readyState >= 1 && videoEl.videoWidth === 0) {
        fail('Unsupported video codec (audio only / 0×0 video)');
      } else {
        fail(`Timed out (${Math.round(timeoutMs / 1000)}s) waiting for video frames`);
      }
    }, timeoutMs);

    videoEl.addEventListener('loadedmetadata', checkReady);
    videoEl.addEventListener('loadeddata', checkReady);
    videoEl.addEventListener('canplay', checkReady);
    videoEl.addEventListener('canplaythrough', checkReady);
    videoEl.addEventListener('resize', checkReady);
    videoEl.addEventListener('error', onError);

    checkReady();
  });
}

// Atomically switches URL on an active <video> without any empty-src load().
export async function loadUrlIntoVideo(videoEl, url, timeoutMs = 10000) {
  if (!videoEl || videoEl._discarded || !url) throw new Error('Invalid video target');

  if (
    !videoEl.error &&
    videoEl.dataset.clipUrl === url &&
    videoEl.getAttribute('src') === url &&
    videoEl.readyState >= 2 &&
    videoEl.videoWidth > 0 &&
    videoEl.videoHeight > 0
  ) {
    return;
  }

  const mySeq = (videoEl._loadSeq || 0) + 1;
  videoEl._loadSeq = mySeq;

  try {
    videoEl.pause();
  } catch {
    // ignore
  }

  videoEl.dataset.clipUrl = url;
  videoEl.setAttribute('src', url);
  videoEl.load();

  await waitForVideoData(videoEl, mySeq, url, timeoutMs);
}

export async function primeVideoDecoder(videoEl) {
  if (!videoEl || videoEl._discarded || videoEl.error || videoEl.readyState < 2) return;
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
            const t = setTimeout(finish, 320);
            videoEl.requestVideoFrameCallback(() => {
              clearTimeout(t);
              finish();
            });
          })
        : sleep(110);

    const playPromise = videoEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      await playPromise.catch(() => {});
    }
    await waitOneFrame;
  } catch {
    // ignore
  } finally {
    try {
      videoEl.pause();
    } catch {
      // ignore
    }
    videoEl.muted = wasMuted;
  }
}

export function seekVideoElement(
  videoEl,
  targetTime,
  { forceWait = false, waitFrame = true, timeoutMs = 2800, postSeekWaitMs = 200 } = {}
) {
  return new Promise((resolve) => {
    if (!videoEl || videoEl._discarded || videoEl.error || !Number.isFinite(videoEl.duration)) {
      resolve(false);
      return;
    }

    const expectedSeq = videoEl._loadSeq;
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
      if (videoEl._discarded || videoEl._loadSeq !== expectedSeq) {
        finish(false);
        return;
      }
      if (seekedFired && frameReady) {
        finish(true);
      }
    };

    const onSeeked = () => {
      if (videoEl._discarded || videoEl._loadSeq !== expectedSeq) {
        finish(false);
        return;
      }
      seekedFired = true;
      if (frameReady) {
        finish(true);
      } else {
        postSeekTimer = setTimeout(() => {
          requestAnimationFrame(() => finish(!videoEl._discarded && videoEl._loadSeq === expectedSeq));
        }, postSeekWaitMs);
      }
    };

    const onFail = () => {
      if (videoEl._discarded || videoEl._loadSeq !== expectedSeq) {
        finish(false);
        return;
      }
      finish(false);
    };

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

let sampleCanvas = null;
let sampleCtx = null;

export function isVideoFrameBlank(videoEl) {
  if (!videoEl || videoEl._discarded || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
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
    return total / (256 * 3) < 1.2;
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

// Single batch probe decoder — reuses 1 element across the batch via atomic src overwrite,
// and DISCARDS (never reuses) if reset or when the batch finishes.
let probeVideo = null;

function getProbeVideo() {
  if (!probeVideo || probeVideo._discarded || !document.body.contains(probeVideo)) {
    probeVideo = createManagedVideo();
  }
  return probeVideo;
}

export function releaseProbeVideo() {
  if (probeVideo) {
    destroyManagedVideo(probeVideo);
    probeVideo = null;
  }
}

async function runProbeOn(v, url) {
  await loadUrlIntoVideo(v, url, 10000);
  const duration = Math.max(0.2, Number.isFinite(v.duration) ? v.duration : 1.0);
  const width = v.videoWidth || 0;
  const height = v.videoHeight || 0;

  if (!width || !height) {
    throw new Error('Zero video dimensions (unsupported video codec)');
  }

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
      ? 'Decoded black frame (may be 10-bit HDR/HEVC or dark footage)'
      : '',
  };
}

export async function probeVideoClip(url) {
  try {
    return await runProbeOn(getProbeVideo(), url);
  } catch (err1) {
    // Discard the potentially wedged probe decoder and retry once on a fresh element
    releaseProbeVideo();
    await sleep(160);
    return await runProbeOn(getProbeVideo(), url);
  }
}

// ---------- Fixed 2-Slot Ping-Pong Preview Pool with Strict Cancellation Tokens ----------
const previewSlots = [null, null];
const slotTokens = [0, 0];
let activeSlotIndex = 0;

function ensureSlot(index) {
  if (!previewSlots[index] || previewSlots[index]._discarded || !document.body.contains(previewSlots[index])) {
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

export function resetPreviewSlot(index) {
  cancelSlotJobs(index);
  if (previewSlots[index]) {
    destroyManagedVideo(previewSlots[index]);
    previewSlots[index] = null;
  }
  return ensureSlot(index);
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

// Permanently discards both preview slots & probe decoder so zero stale error events can linger
export function releaseAllPreviewVideos() {
  cancelSlotJobs(0);
  cancelSlotJobs(1);
  for (let i = 0; i < previewSlots.length; i++) {
    if (previewSlots[i]) {
      destroyManagedVideo(previewSlots[i]);
      previewSlots[i] = null;
    }
  }
  releaseProbeVideo();
}
