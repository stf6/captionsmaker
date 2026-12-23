// Hardware-Decoder-Safe Video Pool (Built for 60+ clips on Mobile & Desktop)
// Key fixes for Android/iOS/Desktop Chrome:
// 1. Host element is NOT occluded (zIndex: 1, opacity: 0.02, 16x16px) so Chrome never culls
//    hardware video texture uploads to canvas.
// 2. Import & Export create a FRESH <video> element per clip and fully destroy it with a brief
//    MediaCodec teardown cooldown — preventing async src-reset races and 3-decoder limits.
// 3. Mobile decoder priming (brief muted play -> 1 decoded frame -> pause) guarantees a real
//    GPU texture is uploaded before drawImage() or seeking.

let poolHost = null;

export function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function ensurePoolHost() {
  if (poolHost && document.body.contains(poolHost)) return poolHost;
  poolHost = document.createElement('div');
  poolHost.id = 'videoPoolHost';
  poolHost.setAttribute('aria-hidden', 'true');
  // Keep above opaque page background (zIndex: 1) with non-zero opacity so Android Chrome's
  // compositor never culls or skips decoding frames for canvas.drawImage().
  Object.assign(poolHost.style, {
    position: 'fixed',
    left: '0',
    bottom: '0',
    width: '16px',
    height: '16px',
    opacity: '0.02',
    pointerEvents: 'none',
    overflow: 'hidden',
    zIndex: '1',
  });
  document.body.appendChild(poolHost);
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
  v.style.width = '16px';
  v.style.height = '16px';
  v.style.position = 'absolute';
  v.style.left = '0';
  v.style.top = '0';
  host.appendChild(v);
  return v;
}

export function releaseVideo(videoEl) {
  if (!videoEl) return;
  try {
    videoEl.pause();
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
  if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      videoEl.removeEventListener('loadeddata', onReady);
      videoEl.removeEventListener('canplay', onReady);
      videoEl.removeEventListener('canplaythrough', onReady);
      videoEl.removeEventListener('error', onError);
      clearTimeout(timer);
    };

    const onReady = () => {
      if (settled) return;
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        settled = true;
        cleanup();
        resolve();
      }
    };

    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Failed to decode video stream'));
    };

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
        resolve();
      } else {
        reject(new Error('Video frame data timed out (codec may be unsupported or decoder busy)'));
      }
    }, timeoutMs);

    videoEl.addEventListener('loadeddata', onReady);
    videoEl.addEventListener('canplay', onReady);
    videoEl.addEventListener('canplaythrough', onReady);
    videoEl.addEventListener('error', onError, { once: true });
  });
}

// Wake up mobile hardware decoder surface by playing muted for 1 decoded frame, then pausing.
export async function primeVideoDecoder(videoEl) {
  if (!videoEl) return;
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
            const t = setTimeout(finish, 220);
            videoEl.requestVideoFrameCallback(() => {
              clearTimeout(t);
              finish();
            });
          })
        : sleep(90);

    const playPromise = videoEl.play();
    if (playPromise && typeof playPromise.then === 'function') {
      await playPromise.catch(() => {});
    }
    await waitOneFrame;
  } catch {
    // Autoplay may be blocked before user gesture; safe to continue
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
    videoEl.dataset.clipUrl === url &&
    videoEl.readyState >= 2 &&
    videoEl.videoWidth > 0 &&
    videoEl.videoHeight > 0
  ) {
    return;
  }

  videoEl.pause();
  videoEl.dataset.clipUrl = url;
  videoEl.src = url;
  videoEl.load();
  await waitForVideoData(videoEl, timeoutMs);
}

// Frame-accurate seek that waits for both 'seeked' AND the presented decoded frame
// via requestVideoFrameCallback (registered BEFORE modifying currentTime).
export function seekVideoElement(
  videoEl,
  targetTime,
  { forceWait = false, waitFrame = true, timeoutMs = 2500 } = {}
) {
  return new Promise((resolve) => {
    if (!videoEl || !Number.isFinite(videoEl.duration)) {
      resolve();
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
      resolve();
      return;
    }

    let settled = false;
    let rvfcId = null;
    let postSeekTimer = null;

    const cleanup = () => {
      videoEl.removeEventListener('seeked', onSeeked);
      videoEl.removeEventListener('error', onDone);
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

    const onDone = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve();
    };

    let seekedFired = false;
    let frameReady = !waitFrame;

    const tryFinish = () => {
      if (seekedFired && frameReady) {
        onDone();
      }
    };

    const onSeeked = () => {
      seekedFired = true;
      if (frameReady) {
        onDone();
      } else {
        // If adjacent timestamps reuse the same source frame (e.g., 24fps clip @ 30fps),
        // rVFC won't fire again; settle after a brief compositor tick.
        postSeekTimer = setTimeout(() => {
          requestAnimationFrame(() => onDone());
        }, 70);
      }
    };

    const hardTimer = setTimeout(onDone, timeoutMs);

    videoEl.addEventListener('seeked', onSeeked, { once: true });
    videoEl.addEventListener('error', onDone, { once: true });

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
        postSeekTimer = setTimeout(() => requestAnimationFrame(() => onDone()), 24);
      }
    } catch {
      onDone();
    }
  });
}

function sampleCanvasLuma(ctx, w, h) {
  try {
    const data = ctx.getImageData(0, 0, w, h).data;
    let nonZeroAlpha = 0;
    let totalLuma = 0;
    const step = 16; // fast sample every 4th pixel
    let samples = 0;
    for (let i = 0; i < data.length; i += step) {
      if (data[i + 3] > 0) nonZeroAlpha += 1;
      totalLuma += data[i] + data[i + 1] + data[i + 2];
      samples += 1;
    }
    return {
      hasPixels: nonZeroAlpha > 0,
      avgBrightness: samples > 0 ? totalLuma / (samples * 3) : 0,
    };
  } catch {
    return { hasPixels: true, avgBrightness: 128 };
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
  const stats = sampleCanvasLuma(ctx, c.width, c.height);
  return {
    thumbUrl: c.toDataURL('image/jpeg', 0.72),
    isBlank: !stats.hasPixels || stats.avgBrightness < 1.2,
  };
}

// Fresh-decoder-per-clip prober: creates 1 <video>, decodes metadata + verified thumbnail,
// then fully destroys the element and pauses 50ms so Android MediaCodec frees the slot cleanly.
async function probeOnce(url) {
  const v = createManagedVideo();
  try {
    await loadUrlIntoVideo(v, url, 10000);
    const duration = Math.max(0.2, Number.isFinite(v.duration) ? v.duration : 1.0);
    const width = v.videoWidth || 0;
    const height = v.videoHeight || 0;

    if (!width || !height) {
      throw new Error('Zero video dimensions (unsupported codec)');
    }

    const firstTime = Math.min(0.3, duration * 0.25);
    await seekVideoElement(v, firstTime, { forceWait: true, waitFrame: true, timeoutMs: 2500 });
    let capture = captureThumbFromVideo(v);

    // If initial frame is black (fade-in OR unprimed mobile MediaCodec), prime with muted play()
    // and sample slightly deeper into the clip.
    if (capture.isBlank) {
      await primeVideoDecoder(v);
      const deeperTime = Math.min(1.2, duration * 0.4);
      await seekVideoElement(v, deeperTime, { forceWait: true, waitFrame: true, timeoutMs: 2500 });
      capture = captureThumbFromVideo(v);
    }

    return {
      duration,
      width,
      height,
      thumbUrl: capture.thumbUrl,
      decodeWarning: capture.isBlank,
    };
  } finally {
    destroyManagedVideo(v);
    await sleep(50);
  }
}

export async function probeVideoClip(url) {
  try {
    return await probeOnce(url);
  } catch {
    // Retry once after a short MediaCodec recovery cooldown
    await sleep(180);
    return await probeOnce(url);
  }
}

// 2-slot Ping-Pong Video Pool for zero-hitch live preview playback
const previewSlots = [null, null];
let activeSlotIndex = 0;

function getSlot(index) {
  if (!previewSlots[index] || !document.body.contains(previewSlots[index])) {
    previewSlots[index] = createManagedVideo();
  }
  return previewSlots[index];
}

export function getActivePreviewVideo() {
  return getSlot(activeSlotIndex);
}

export function getStandbyPreviewVideo() {
  return getSlot(1 - activeSlotIndex);
}

export function swapPreviewSlots() {
  const prev = previewSlots[activeSlotIndex];
  if (prev) {
    prev.pause();
    prev.muted = true;
  }
  activeSlotIndex = 1 - activeSlotIndex;
  return getSlot(activeSlotIndex);
}

export function resetPreviewSlot(index) {
  if (previewSlots[index]) {
    destroyManagedVideo(previewSlots[index]);
    previewSlots[index] = null;
  }
  return getSlot(index);
}

export function getActiveSlotIndex() {
  return activeSlotIndex;
}

export function getStandbySlotIndex() {
  return 1 - activeSlotIndex;
}

export function pauseAllPreviewVideos() {
  previewSlots.forEach((v) => {
    if (v) {
      v.pause();
      v.muted = true;
    }
  });
}

export function releaseAllPreviewVideos() {
  for (let i = 0; i < previewSlots.length; i++) {
    if (previewSlots[i]) {
      destroyManagedVideo(previewSlots[i]);
      previewSlots[i] = null;
    }
  }
}
