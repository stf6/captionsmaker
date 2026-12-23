// Hardware-Decoder-Safe Video Pool
// Mobile & desktop browsers strictly limit concurrent hardware video decoders (often 3–4 on Android).
// Instead of storing a permanent <video> element per clip, we keep all <video> elements inside a tiny
// DOM-attached host (so mobile browsers never throttle their texture compositor) and reuse at most
// 1 decoder for import, 2 ping-pong decoders for live preview, and 1 decoder for frame-accurate export.

let poolHost = null;

function ensurePoolHost() {
  if (poolHost && document.body.contains(poolHost)) return poolHost;
  poolHost = document.createElement('div');
  poolHost.id = 'videoPoolHost';
  poolHost.setAttribute('aria-hidden', 'true');
  Object.assign(poolHost.style, {
    position: 'fixed',
    left: '0',
    top: '0',
    width: '2px',
    height: '2px',
    opacity: '0.001',
    pointerEvents: 'none',
    overflow: 'hidden',
    zIndex: '-1',
  });
  document.body.appendChild(poolHost);
  return poolHost;
}

export function createManagedVideo() {
  const host = ensurePoolHost();
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.setAttribute('webkit-playsinline', '');
  v.preload = 'auto';
  v.crossOrigin = 'anonymous';
  v.style.width = '2px';
  v.style.height = '2px';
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

export function waitForVideoData(videoEl, timeoutMs = 8000) {
  if (!videoEl) return Promise.resolve();
  if (videoEl.readyState >= 2 && videoEl.videoWidth > 0) return Promise.resolve();

  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      videoEl.removeEventListener('loadeddata', onReady);
      videoEl.removeEventListener('canplay', onReady);
      videoEl.removeEventListener('error', onError);
      clearTimeout(timer);
    };
    const onReady = () => {
      if (settled) return;
      if (videoEl.readyState >= 2) {
        settled = true;
        cleanup();
        resolve();
      }
    };
    const onError = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Failed to decode video clip'));
    };
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      if (videoEl.readyState >= 1) resolve();
      else reject(new Error('Timed out loading video clip'));
    }, timeoutMs);

    videoEl.addEventListener('loadeddata', onReady);
    videoEl.addEventListener('canplay', onReady);
    videoEl.addEventListener('error', onError, { once: true });
  });
}

export async function loadUrlIntoVideo(videoEl, url, timeoutMs = 8000) {
  if (!videoEl || !url) return;
  if (videoEl.dataset.clipUrl === url && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
    return;
  }

  videoEl.pause();
  videoEl.dataset.clipUrl = url;
  videoEl.src = url;
  videoEl.load();
  await waitForVideoData(videoEl, timeoutMs);
}

// Frame-accurate seek that waits for both 'seeked' AND the decoded frame presentation
// via requestVideoFrameCallback (registered BEFORE changing currentTime).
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
      videoEl.readyState >= 2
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
        // If browser reused the same decoded frame (e.g., 24fps clip at 30fps export),
        // rVFC won't fire again — settle cleanly after a brief compositor tick.
        postSeekTimer = setTimeout(() => {
          requestAnimationFrame(() => onDone());
        }, 85);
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

function captureThumbFromVideo(videoEl) {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 128;
  const ctx = c.getContext('2d');
  const vw = videoEl.videoWidth || 96;
  const vh = videoEl.videoHeight || 128;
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
  return c.toDataURL('image/jpeg', 0.72);
}

// Single-decoder metadata & thumbnail extractor — releases decoder after every clip
let loaderVideo = null;

export async function probeVideoClip(url) {
  if (!loaderVideo) {
    loaderVideo = createManagedVideo();
  }

  try {
    await loadUrlIntoVideo(loaderVideo, url, 10000);
    const duration = Math.max(0.2, Number.isFinite(loaderVideo.duration) ? loaderVideo.duration : 1.0);
    const thumbTime = Math.min(0.25, duration * 0.25);
    await seekVideoElement(loaderVideo, thumbTime, { forceWait: true, waitFrame: true, timeoutMs: 2500 });
    const thumbUrl = captureThumbFromVideo(loaderVideo);
    return {
      duration,
      width: loaderVideo.videoWidth || 0,
      height: loaderVideo.videoHeight || 0,
      thumbUrl,
    };
  } finally {
    // Always immediately free hardware decoder slot before loading the next file
    releaseVideo(loaderVideo);
  }
}

// 2-slot Ping-Pong Video Pool for zero-hitch live preview playback
const previewSlots = [null, null];
let activeSlotIndex = 0;
let cueToken = 0;

function getSlot(index) {
  if (!previewSlots[index]) {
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

export async function cuePreviewSlot(slotIndex, url, targetTime, { waitFrame = false } = {}) {
  const token = ++cueToken;
  const v = getSlot(slotIndex);
  try {
    await loadUrlIntoVideo(v, url, 6000);
    if (token !== cueToken && slotIndex !== activeSlotIndex) {
      // A newer standby cue superseded this one; still fine
    }
    await seekVideoElement(v, targetTime, { forceWait: false, waitFrame, timeoutMs: 1800 });
    return v;
  } catch {
    return v;
  }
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
  previewSlots.forEach((v) => releaseVideo(v));
  if (loaderVideo) releaseVideo(loaderVideo);
}
