import { state, buildTimeline, findTimelineEntryAt, getCanvasDimensions } from './state.js';
import { renderFrame } from './renderer.js';
import { renderAmbientAudioBuffer } from './audio.js';

const audioSourceCache = new WeakMap();

function waitForReadyFrame(videoEl, timeoutMs = 1500) {
  if (!videoEl || videoEl.readyState >= 2) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      videoEl.removeEventListener('loadeddata', finish);
      videoEl.removeEventListener('canplay', finish);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    videoEl.addEventListener('loadeddata', finish, { once: true });
    videoEl.addEventListener('canplay', finish, { once: true });
  });
}

function yieldPaintTick() {
  return Promise.race([
    new Promise((r) => requestAnimationFrame(r)),
    new Promise((r) => setTimeout(r, 34)),
  ]);
}

export function seekVideoElement(videoEl, targetTime, { forceWait = false, timeoutMs = 2500 } = {}) {
  return new Promise((resolve) => {
    if (!videoEl || !Number.isFinite(videoEl.duration)) {
      resolve();
      return;
    }

    const clamped = Math.min(Math.max(0, targetTime), Math.max(0, videoEl.duration - 0.03));
    if (!forceWait && Math.abs(videoEl.currentTime - clamped) < 0.005 && !videoEl.seeking && videoEl.readyState >= 2) {
      resolve();
      return;
    }

    let settled = false;
    const finish = async () => {
      if (settled) return;
      settled = true;
      videoEl.removeEventListener('seeked', onSeeked);
      clearTimeout(timer);
      if (videoEl.readyState < 2) {
        await waitForReadyFrame(videoEl, 1000);
      }
      resolve();
    };

    const onSeeked = () => finish();
    const timer = setTimeout(finish, timeoutMs);

    videoEl.addEventListener('seeked', onSeeked, { once: true });
    try {
      videoEl.currentTime = clamped;
      // If currentTime didn't actually change (already at exact timestamp) and not seeking
      if (!videoEl.seeking && Math.abs(videoEl.currentTime - clamped) < 0.003 && videoEl.readyState >= 2) {
        finish();
      }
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
      // Try next profile
    }
  }
  return null;
}

async function checkAacEncoderSupport(sampleRate, numberOfChannels) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return false;
  }
  try {
    const res = await AudioEncoder.isConfigSupported({
      codec: 'mp4a.40.2',
      sampleRate,
      numberOfChannels,
      bitrate: 128_000,
    });
    return Boolean(res.supported);
  } catch {
    return false;
  }
}

async function encodeAudioBufferToMuxer(audioBuffer, muxer, onProgress) {
  const sampleRate = audioBuffer.sampleRate;
  const numberOfChannels = audioBuffer.numberOfChannels;
  let encodeError = null;

  const audioEncoder = new AudioEncoder({
    output: (chunk, meta) => muxer.addAudioChunk(chunk, meta),
    error: (err) => {
      encodeError = err;
    },
  });

  audioEncoder.configure({
    codec: 'mp4a.40.2',
    sampleRate,
    numberOfChannels,
    bitrate: 128_000,
  });

  const totalSamples = audioBuffer.length;
  const chunkSize = 4096;

  for (let offset = 0; offset < totalSamples; offset += chunkSize) {
    if (encodeError) {
      audioEncoder.close();
      throw encodeError;
    }
    const frames = Math.min(chunkSize, totalSamples - offset);
    const planar = new Float32Array(frames * numberOfChannels);
    for (let ch = 0; ch < numberOfChannels; ch++) {
      const src = audioBuffer.getChannelData(ch);
      planar.set(src.subarray(offset, offset + frames), ch * frames);
    }

    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: frames,
      numberOfChannels,
      timestamp: Math.round((offset / sampleRate) * 1_000_000),
      data: planar,
    });

    audioEncoder.encode(audioData);
    audioData.close();

    if (audioEncoder.encodeQueueSize > 16) {
      await new Promise((r) => setTimeout(r, 8));
    }
  }

  onProgress(0.96, 'Flushing AAC audio track…');
  await audioEncoder.flush();
  audioEncoder.close();
}

async function exportWithWebCodecs({ width, height, fps, timeline, ambientBuffer, onProgress, signal }) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('WebCodecs API not available in this browser');
  }

  const bitrate = width * height >= 1920 * 1080 ? 8_500_000 : width * height >= 1280 * 720 ? 5_500_000 : 3_200_000;
  const codec = await pickSupportedAvcCodec(width, height, fps, bitrate);
  if (!codec) {
    throw new Error('H.264 WebCodecs encoding not supported on this device');
  }

  let includeAudio = false;
  if (ambientBuffer) {
    includeAudio = await checkAacEncoderSupport(ambientBuffer.sampleRate, ambientBuffer.numberOfChannels);
    if (!includeAudio) {
      // Browser cannot encode AAC via WebCodecs; fall back to MediaRecorder so user gets ambient audio
      throw new Error('AAC WebCodecs unavailable; using MediaRecorder for audio');
    }
  }

  onProgress(0.02, 'Loading MP4 muxer…');
  const { Muxer, ArrayBufferTarget } = await import(
    'https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs'
  );

  const target = new ArrayBufferTarget();
  const muxerOptions = {
    target,
    video: {
      codec: 'avc',
      width,
      height,
    },
    fastStart: 'in-memory',
  };

  if (includeAudio && ambientBuffer) {
    muxerOptions.audio = {
      codec: 'aac',
      numberOfChannels: ambientBuffer.numberOfChannels,
      sampleRate: ambientBuffer.sampleRate,
    };
  }

  const muxer = new Muxer(muxerOptions);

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

  // Pre-warm all unique video elements at their first trimStart so decoders are ready
  onProgress(0.04, 'Preparing video clip decoders…');
  const warmed = new Set();
  for (const entry of timeline.entries) {
    if (!entry.clip.isDemo && entry.clip.videoEl && !warmed.has(entry.clip.videoEl)) {
      warmed.add(entry.clip.videoEl);
      entry.clip.videoEl.pause();
      await seekVideoElement(entry.clip.videoEl, entry.clipStart, { forceWait: true });
    }
  }

  const totalFrames = Math.max(1, Math.ceil(timeline.totalDuration * fps));
  const frameDurationUs = Math.round(1_000_000 / fps);
  let lastEntryIndex = -1;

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
    const isClipBoundary = active && active.entry.entryIndex !== lastEntryIndex;

    if (active && !active.entry.clip.isDemo && active.entry.clip.videoEl) {
      const targetSrcTime = active.entry.clipStart + active.localTime;
      await seekVideoElement(active.entry.clip.videoEl, targetSrcTime, {
        forceWait: isClipBoundary,
      });
      // Give the browser one paint tick on hard clip cuts so the newly decoded texture is uploaded
      if (isClipBoundary) {
        await yieldPaintTick();
      }
    }

    renderFrame(ctx, width, height, active, t);

    const frame = new VideoFrame(canvas, {
      timestamp: Math.round((frameIdx * 1_000_000) / fps),
      duration: frameDurationUs,
    });

    // Insert a clean keyframe on every clip cut and every 2 seconds to eliminate transition jitter
    const keyFrame = Boolean(isClipBoundary) || frameIdx % (fps * 2) === 0;
    encoder.encode(frame, { keyFrame });
    frame.close();

    if (active) lastEntryIndex = active.entry.entryIndex;

    while (encoder.encodeQueueSize > 8) {
      await new Promise((r) => setTimeout(r, 10));
    }

    if (frameIdx % 2 === 0 || frameIdx === totalFrames - 1) {
      onProgress(
        0.06 + 0.84 * ((frameIdx + 1) / totalFrames),
        `Encoding MP4 frame ${frameIdx + 1} / ${totalFrames}`
      );
    }
  }

  onProgress(0.92, 'Flushing video encoder…');
  await encoder.flush();
  encoder.close();

  if (includeAudio && ambientBuffer) {
    onProgress(0.94, 'Encoding ambient audio track…');
    await encodeAudioBufferToMuxer(ambientBuffer, muxer, onProgress);
  }

  onProgress(0.98, 'Finalizing MP4 file…');
  muxer.finalize();

  const blob = new Blob([target.buffer], { type: 'video/mp4' });
  triggerDownload(blob, `captionsmaker-${Date.now()}.mp4`);
  onProgress(1, 'Done!');
  return { format: includeAudio ? 'MP4 (H.264 + AAC Audio)' : 'MP4 (H.264)' };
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

async function exportWithMediaRecorder({ width, height, fps, timeline, keepClipAudio, ambientBuffer, onProgress, signal }) {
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
  let ambientSrc = null;

  if (keepClipAudio || ambientBuffer) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = audioCtx.createMediaStreamDestination();

      if (keepClipAudio) {
        state.clips.forEach((clip) => {
          if (!clip.isDemo && clip.videoEl) {
            let src = audioSourceCache.get(clip.videoEl);
            if (!src) {
              src = audioCtx.createMediaElementSource(clip.videoEl);
              audioSourceCache.set(clip.videoEl, src);
            }
            src.connect(dest);
          }
        });
      }

      if (ambientBuffer) {
        ambientSrc = audioCtx.createBufferSource();
        ambientSrc.buffer = ambientBuffer;
        ambientSrc.connect(dest);
      }

      tracks.push(...dest.stream.getAudioTracks());
    } catch {
      // Proceed video-only if audio graph fails
    }
  }

  const combinedStream = new MediaStream(tracks);
  const mimeType = pickRecorderMimeType();
  const options = { videoBitsPerSecond: 6_500_000 };
  if (mimeType) options.mimeType = mimeType;

  const chunks = [];
  const recorder = new MediaRecorder(combinedStream, options);
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopPromise = new Promise((resolve) => {
    recorder.onstop = resolve;
  });

  // Pre-seek all clips to their initial trimStart to eliminate switch hitch
  state.clips.forEach((c) => {
    if (c.videoEl) {
      c.videoEl.pause();
      c.videoEl.muted = !keepClipAudio;
    }
  });
  for (const entry of timeline.entries) {
    if (!entry.clip.isDemo && entry.clip.videoEl) {
      await seekVideoElement(entry.clip.videoEl, entry.clipStart, { forceWait: true });
      break;
    }
  }

  let currentEntryIdx = -1;
  let activeVideo = null;

  recorder.start(100);
  if (ambientSrc && audioCtx) {
    if (audioCtx.state === 'suspended') await audioCtx.resume().catch(() => {});
    ambientSrc.start(0);
  }
  const startPerf = performance.now();

  await new Promise((resolve, reject) => {
    const tick = () => {
      if (signal.aborted) {
        if (activeVideo) activeVideo.pause();
        if (ambientSrc) {
          try { ambientSrc.stop(); } catch {}
        }
        recorder.stop();
        reject(new Error('Export cancelled'));
        return;
      }

      const elapsed = (performance.now() - startPerf) / 1000;
      if (elapsed >= timeline.totalDuration) {
        if (activeVideo) activeVideo.pause();
        if (ambientSrc) {
          try { ambientSrc.stop(); } catch {}
        }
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
            activeVideo.muted = !keepClipAudio;
            if (Math.abs(activeVideo.currentTime - active.entry.clipStart) > 0.05) {
              activeVideo.currentTime = active.entry.clipStart;
            }
            activeVideo.play().catch(() => {});
          } else {
            activeVideo = null;
          }

          // Pre-cue the next clip if it uses a different video element
          const nextEntry = timeline.entries[currentEntryIdx + 1];
          if (
            nextEntry &&
            !nextEntry.clip.isDemo &&
            nextEntry.clip.videoEl &&
            nextEntry.clip.videoEl !== activeVideo
          ) {
            nextEntry.clip.videoEl.pause();
            nextEntry.clip.videoEl.currentTime = nextEntry.clipStart;
          }
        }
        renderFrame(ctx, width, height, active, elapsed);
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

  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }

  const { width, height } = getCanvasDimensions(state.aspectRatio, state.exportQuality);
  const fps = Number(state.exportFps) || 30;
  const keepClipAudio = state.audioMode === 'keep';

  let ambientBuffer = null;
  if (state.music.preset !== 'none') {
    onProgress(0.01, 'Synthesizing ambient audio track…');
    ambientBuffer = await renderAmbientAudioBuffer(state.music, timeline.totalDuration, 44100);
  }

  if (!keepClipAudio) {
    try {
      return await exportWithWebCodecs({
        width,
        height,
        fps,
        timeline,
        ambientBuffer,
        onProgress,
        signal,
      });
    } catch (err) {
      if (signal.aborted) throw err;
      onProgress(0.02, 'Switching to MediaRecorder fallback…');
    }
  }

  return await exportWithMediaRecorder({
    width,
    height,
    fps,
    timeline,
    keepClipAudio,
    ambientBuffer,
    onProgress,
    signal,
  });
}
