import { state, buildTimeline, findTimelineEntryAt, getCanvasDimensions } from './state.js';
import { renderFrame } from './renderer.js';

const audioSourceCache = new WeakMap();

export function seekVideoElement(videoEl, targetTime) {
  return new Promise((resolve) => {
    if (!videoEl || !Number.isFinite(videoEl.duration)) {
      resolve();
      return;
    }

    const clamped = Math.min(Math.max(0, targetTime), Math.max(0, videoEl.duration - 0.02));
    if (Math.abs(videoEl.currentTime - clamped) < 0.008 && videoEl.readyState >= 2) {
      resolve();
      return;
    }

    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      videoEl.removeEventListener('seeked', onSeeked);
      clearTimeout(timer);
      resolve();
    };

    const onSeeked = () => finish();
    const timer = setTimeout(finish, 400);

    videoEl.addEventListener('seeked', onSeeked, { once: true });
    try {
      videoEl.currentTime = clamped;
    } catch {
      finish();
    }
  });
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1000);
}

async function pickSupportedAvcCodec(width, height, fps, bitrate) {
  const candidates = ['avc1.640028', 'avc1.4d002a', 'avc1.42001f'];
  for (const codec of candidates) {
    try {
      const check = await VideoEncoder.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
      });
      if (check.supported) return codec;
    } catch {
      // Try next codec profile
    }
  }
  return null;
}

async function exportWithWebCodecs({ width, height, fps, timeline, onProgress, signal }) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('WebCodecs API not available in this browser');
  }

  const bitrate = width * height >= 1920 * 1080 ? 8_000_000 : 5_000_000;
  const codec = await pickSupportedAvcCodec(width, height, fps, bitrate);
  if (!codec) {
    throw new Error('H.264 WebCodecs encoding not supported on this device');
  }

  onProgress(0.02, 'Loading MP4 muxer…');
  const { Muxer, ArrayBufferTarget } = await import(
    'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs'
  );

  const target = new ArrayBufferTarget();
  const muxer = new Muxer({
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    fastStart: 'in-memory',
  });

  let encodeError = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encodeError = err;
    },
  });

  encoder.configure({
    codec,
    width,
    height,
    bitrate,
    framerate: fps,
  });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  // Pause all source videos before frame-accurate seeking
  state.clips.forEach((c) => {
    if (c.videoEl && !c.videoEl.paused) c.videoEl.pause();
  });

  const totalFrames = Math.max(1, Math.ceil(timeline.totalDuration * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);

  for (let frameIdx = 0; frameIdx < totalFrames; frameIdx++) {
    if (signal.aborted) {
      encoder.close();
      throw new Error('Export cancelled');
    }
    if (encodeError) {
      encoder.close();
      throw encodeError;
    }

    const t = frameIdx / fps;
    const active = findTimelineEntryAt(timeline, t);
    if (active && !active.entry.clip.isDemo && active.entry.clip.videoEl) {
      await seekVideoElement(active.entry.clip.videoEl, active.entry.clipStart + active.localTime);
    }

    renderFrame(ctx, width, height, active);

    const frame = new VideoFrame(canvas, {
      timestamp: Math.round((frameIdx * 1_000_000) / fps),
      duration: frameDurationUs,
    });

    const keyFrame = frameIdx % (fps * 2) === 0;
    encoder.encode(frame, { keyFrame });
    frame.close();

    // Prevent encoder queue saturation
    while (encoder.encodeQueueSize > 8) {
      await new Promise((r) => setTimeout(r, 12));
    }

    if (frameIdx % 3 === 0 || frameIdx === totalFrames - 1) {
      onProgress(
        0.05 + 0.9 * ((frameIdx + 1) / totalFrames),
        `Encoding MP4 frame ${frameIdx + 1} / ${totalFrames}`
      );
    }
  }

  onProgress(0.97, 'Finalizing MP4 file…');
  await encoder.flush();
  encoder.close();
  muxer.finalize();

  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  triggerDownload(blob, `captionsmaker-${Date.now()}.mp4`);
  onProgress(1, 'Done!');
  return { format: 'MP4' };
}

function pickRecorderMimeType() {
  const candidates = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm',
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

async function exportWithMediaRecorder({ width, height, fps, timeline, keepAudio, onProgress, signal }) {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder is not supported in this browser');
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  const canvasStream = canvas.captureStream(fps);
  const tracks = [...canvasStream.getVideoTracks()];

  let audioCtx = null;
  if (keepAudio) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = audioCtx.createMediaStreamDestination();
      state.clips.forEach((clip) => {
        if (!clip.isDemo && clip.videoEl) {
          let src = audioSourceCache.get(clip.videoEl);
          if (!src) {
            src = audioCtx.createMediaElementSource(clip.videoEl);
            audioSourceCache.set(clip.videoEl, src);
          }
          src.connect(dest);
          src.connect(audioCtx.destination);
        }
      });
      tracks.push(...dest.stream.getAudioTracks());
    } catch {
      // Proceed video-only if audio graph cannot attach
    }
  }

  const combinedStream = new MediaStream(tracks);
  const mimeType = pickRecorderMimeType();
  const options = { videoBitsPerSecond: 6_000_000 };
  if (mimeType) options.mimeType = mimeType;

  const chunks = [];
  const recorder = new MediaRecorder(combinedStream, options);
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise((resolve) => {
    recorder.onstop = resolve;
  });

  // Reset clips
  state.clips.forEach((c) => {
    if (c.videoEl) {
      c.videoEl.pause();
      c.videoEl.muted = !keepAudio;
    }
  });

  let currentEntryIdx = -1;
  let activeVideo = null;

  // Pre-seek first clip
  const firstEntry = timeline.entries[0];
  if (firstEntry && !firstEntry.clip.isDemo && firstEntry.clip.videoEl) {
    await seekVideoElement(firstEntry.clip.videoEl, firstEntry.clipStart);
  }

  recorder.start(100);
  const startPerf = performance.now();

  await new Promise((resolve, reject) => {
    const tick = () => {
      if (signal.aborted) {
        if (activeVideo) activeVideo.pause();
        recorder.stop();
        reject(new Error('Export cancelled'));
        return;
      }

      const elapsed = (performance.now() - startPerf) / 1000;
      if (elapsed >= timeline.totalDuration) {
        if (activeVideo) activeVideo.pause();
        resolve();
        return;
      }

      const active = findTimelineEntryAt(timeline, elapsed);
      if (active) {
        if (active.entry.entryIndex !== currentEntryIdx) {
          if (activeVideo) activeVideo.pause();
          currentEntryIdx = active.entry.entryIndex;
          const clip = active.entry.clip;
          if (!clip.isDemo && clip.videoEl) {
            activeVideo = clip.videoEl;
            activeVideo.muted = !keepAudio;
            activeVideo.currentTime = active.entry.clipStart;
            activeVideo.play().catch(() => {});
          } else {
            activeVideo = null;
          }
        }
        renderFrame(ctx, width, height, active);
      }

      const pct = Math.min(0.98, elapsed / timeline.totalDuration);
      onProgress(pct, `Recording real-time (${elapsed.toFixed(1)}s / ${timeline.totalDuration.toFixed(1)}s)`);
      requestAnimationFrame(tick);
    };

    requestAnimationFrame(tick);
  });

  recorder.stop();
  await stopPromise;

  state.clips.forEach((c) => {
    if (c.videoEl) {
      c.videoEl.pause();
      c.videoEl.muted = true;
    }
  });

  if (audioCtx) {
    audioCtx.close().catch(() => {});
  }

  const isMp4 = mimeType.includes('mp4');
  const ext = isMp4 ? 'mp4' : 'webm';
  const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
  triggerDownload(blob, `captionsmaker-${Date.now()}.${ext}`);
  onProgress(1, 'Done!');
  return { format: ext.toUpperCase() };
}

export async function exportVideo({ onProgress, signal }) {
  const timeline = buildTimeline();
  if (!timeline.entries.length) {
    throw new Error('Add at least one video clip (or click Try Demo Clips) before exporting.');
  }

  // Ensure fonts are fully loaded before canvas rendering
  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }

  const { width, height } = getCanvasDimensions(state.aspectRatio, state.exportQuality);
  const fps = Number(state.exportFps) || 30;
  const keepAudio = state.audioMode === 'keep';

  if (!keepAudio) {
    try {
      return await exportWithWebCodecs({ width, height, fps, timeline, onProgress, signal });
    } catch (err) {
      if (signal.aborted) throw err;
      onProgress(0.02, 'Switching to browser MediaRecorder fallback…');
    }
  }

  return await exportWithMediaRecorder({
    width,
    height,
    fps,
    timeline,
    keepAudio,
    onProgress,
    signal,
  });
}
