import { state, buildTimeline, findTimelineEntryAt, getCanvasDimensions } from './state.js';
import { renderFrame } from './renderer.js';
import { renderAmbientAudioBuffer } from './audio.js';
import {
  createManagedVideo,
  destroyManagedVideo,
  loadUrlIntoVideo,
  seekVideoElement,
  releaseAllPreviewVideos,
} from './videoPool.js';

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

async function pickSupportedAudioCodec(numberOfChannels = 2) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return null;
  }

  // Try AAC (most universal for Reels/TikTok/iOS) first at 48kHz & 44.1kHz,
  // then Opus at 48kHz (universally supported in WebCodecs Chrome on Android/Linux/Desktop)
  const candidates = [
    { webCodec: 'mp4a.40.2', muxerCodec: 'aac', sampleRate: 48000, bitrate: 128_000 },
    { webCodec: 'mp4a.40.2', muxerCodec: 'aac', sampleRate: 44100, bitrate: 128_000 },
    { webCodec: 'opus', muxerCodec: 'opus', sampleRate: 48000, bitrate: 128_000 },
  ];

  for (const cfg of candidates) {
    try {
      const res = await AudioEncoder.isConfigSupported({
        codec: cfg.webCodec,
        sampleRate: cfg.sampleRate,
        numberOfChannels,
        bitrate: cfg.bitrate,
      });
      if (res.supported) return cfg;
    } catch {
      // try next
    }
  }
  return null;
}

async function encodeAudioBufferToMuxer(audioBuffer, audioCfg, muxer, onProgress) {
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
    codec: audioCfg.webCodec,
    sampleRate,
    numberOfChannels,
    bitrate: audioCfg.bitrate,
  });

  const totalSamples = audioBuffer.length;
  // Opus prefers 20ms (960 samples at 48kHz); 960 divides cleanly into 48000 and works well for AAC too
  const chunkSize = audioCfg.muxerCodec === 'opus' ? 960 : 4096;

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

    if (audioEncoder.encodeQueueSize > 24) {
      await new Promise((r) => setTimeout(r, 8));
    }
  }

  onProgress(0.96, `Flushing ${audioCfg.muxerCodec.toUpperCase()} audio track…`);
  await audioEncoder.flush();
  audioEncoder.close();
}

async function exportWithWebCodecs({ width, height, fps, timeline, wantAmbient, onProgress, signal }) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('WebCodecs API not available in this browser');
  }

  const bitrate =
    width * height >= 1920 * 1080 ? 8_500_000 : width * height >= 1280 * 720 ? 5_500_000 : 3_200_000;
  const codec = await pickSupportedAvcCodec(width, height, fps, bitrate);
  if (!codec) {
    throw new Error('H.264 WebCodecs encoding not supported on this device');
  }

  let audioCfg = null;
  let ambientBuffer = null;

  // Compute exact integer frame counts per entry to eliminate floating-point boundary drift
  const entryPlans = timeline.entries.map((entry) => ({
    entry,
    frameCount: Math.max(1, Math.round(entry.duration * fps)),
  }));
  const totalFrames = entryPlans.reduce((sum, p) => sum + p.frameCount, 0);
  const exactTotalDuration = totalFrames / fps;

  if (wantAmbient) {
    audioCfg = await pickSupportedAudioCodec(2);
    if (!audioCfg) {
      throw new Error('WebCodecs audio encoder unavailable; switching to MediaRecorder');
    }
    onProgress(0.02, 'Synthesizing ambient audio track…');
    ambientBuffer = await renderAmbientAudioBuffer(state.music, exactTotalDuration, audioCfg.sampleRate);
  }

  onProgress(0.04, 'Loading MP4 muxer…');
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

  if (ambientBuffer && audioCfg) {
    muxerOptions.audio = {
      codec: audioCfg.muxerCodec,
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

  // Single dedicated DOM-attached export video decoder (uses only 1 hardware decoder slot!)
  const exportVideo = createManagedVideo();
  const frameDurationUs = Math.round(1_000_000 / fps);
  let globalFrameIdx = 0;

  try {
    for (let pIdx = 0; pIdx < entryPlans.length; pIdx++) {
      const { entry, frameCount } = entryPlans[pIdx];
      const clip = entry.clip;

      if (!clip.isDemo && clip.url) {
        onProgress(
          0.05 + 0.85 * (globalFrameIdx / totalFrames),
          `Loading clip ${pIdx + 1}/${entryPlans.length}…`
        );
        await loadUrlIntoVideo(exportVideo, clip.url, 10000);
        // Cleanly seek to exact clipStart and wait for the decoded texture to present
        await seekVideoElement(exportVideo, entry.clipStart, {
          forceWait: true,
          waitFrame: true,
          timeoutMs: 3000,
        });
      }

      let lastRequestedSrcTime = -1;

      for (let f = 0; f < frameCount; f++) {
        if (signal.aborted) {
          throw new Error('Export cancelled');
        }
        if (encodeError) {
          throw encodeError;
        }

        const localTime = f / fps;
        const globalTime = globalFrameIdx / fps;

        if (!clip.isDemo && clip.url) {
          const maxSrc = Math.max(0, (exportVideo.duration || clip.duration) - 0.04);
          let targetSrcTime = Math.min(entry.clipStart + localTime, maxSrc);
          // Enforce monotonic forward step inside each clip segment to prevent VFR back-snap jitter
          if (lastRequestedSrcTime >= 0 && targetSrcTime < lastRequestedSrcTime) {
            targetSrcTime = lastRequestedSrcTime;
          }
          lastRequestedSrcTime = targetSrcTime;

          if (f > 0) {
            await seekVideoElement(exportVideo, targetSrcTime, {
              forceWait: false,
              waitFrame: true,
              timeoutMs: 2500,
            });
          }
        }

        renderFrame(
          ctx,
          width,
          height,
          { entry, localTime, globalTime },
          globalTime,
          clip.isDemo ? null : exportVideo
        );

        const frame = new VideoFrame(canvas, {
          timestamp: Math.round((globalFrameIdx * 1_000_000) / fps),
          duration: frameDurationUs,
        });

        // Keyframe on every clip cut (f === 0) and every 2 seconds for crisp cuts
        const keyFrame = f === 0 || globalFrameIdx % (fps * 2) === 0;
        encoder.encode(frame, { keyFrame });
        frame.close();

        globalFrameIdx += 1;

        while (encoder.encodeQueueSize > 6) {
          await new Promise((r) => setTimeout(r, 10));
        }

        if (globalFrameIdx % 2 === 0 || globalFrameIdx === totalFrames) {
          onProgress(
            0.05 + 0.85 * (globalFrameIdx / totalFrames),
            `Encoding MP4 frame ${globalFrameIdx} / ${totalFrames}`
          );
        }
      }
    }

    onProgress(0.92, 'Flushing video encoder…');
    await encoder.flush();
    encoder.close();

    if (ambientBuffer && audioCfg) {
      onProgress(0.94, `Encoding ${audioCfg.muxerCodec.toUpperCase()} audio…`);
      await encodeAudioBufferToMuxer(ambientBuffer, audioCfg, muxer, onProgress);
    }

    onProgress(0.98, 'Finalizing MP4 file…');
    muxer.finalize();

    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    triggerDownload(blob, `captionsmaker-${Date.now()}.mp4`);
    onProgress(1, 'Done!');
    return {
      format:
        ambientBuffer && audioCfg
          ? `MP4 (H.264 + ${audioCfg.muxerCodec.toUpperCase()})`
          : 'MP4 (H.264)',
    };
  } catch (err) {
    try {
      if (encoder.state !== 'closed') encoder.close();
    } catch {
      // ignore
    }
    throw err;
  } finally {
    destroyManagedVideo(exportVideo);
  }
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

// 2-slot ping-pong MediaRecorder fallback (used only when keeping original clip audio or lacking WebCodecs)
async function exportWithMediaRecorder({ width, height, fps, timeline, keepClipAudio, wantAmbient, onProgress, signal }) {
  if (typeof MediaRecorder === 'undefined') {
    throw new Error('MediaRecorder is not supported in this browser');
  }

  let ambientBuffer = null;
  if (wantAmbient) {
    onProgress(0.02, 'Synthesizing ambient audio track…');
    ambientBuffer = await renderAmbientAudioBuffer(state.music, timeline.totalDuration, 44100);
  }

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  const slots = [createManagedVideo(), createManagedVideo()];
  let activeSlot = 0;

  const canvasStream = canvas.captureStream(fps);
  const tracks = [...canvasStream.getVideoTracks()];

  let audioCtx = null;
  let ambientSrc = null;

  if (keepClipAudio || ambientBuffer) {
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      const dest = audioCtx.createMediaStreamDestination();

      if (keepClipAudio) {
        slots.forEach((v) => {
          const src = audioCtx.createMediaElementSource(v);
          src.connect(dest);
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

  try {
    // Pre-cue entry 0 on slot 0 and entry 1 on slot 1
    const first = timeline.entries[0];
    if (first && !first.clip.isDemo) {
      await loadUrlIntoVideo(slots[0], first.clip.url, 8000);
      await seekVideoElement(slots[0], first.clipStart, { forceWait: true, waitFrame: true });
    }
    const second = timeline.entries[1];
    if (second && !second.clip.isDemo) {
      loadUrlIntoVideo(slots[1], second.clip.url, 8000)
        .then(() => seekVideoElement(slots[1], second.clipStart, { forceWait: false, waitFrame: false }))
        .catch(() => {});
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
          slots.forEach((v) => v.pause());
          if (ambientSrc) {
            try { ambientSrc.stop(); } catch {}
          }
          recorder.stop();
          reject(new Error('Export cancelled'));
          return;
        }

        const elapsed = (performance.now() - startPerf) / 1000;
        if (elapsed >= timeline.totalDuration) {
          slots.forEach((v) => v.pause());
          if (ambientSrc) {
            try { ambientSrc.stop(); } catch {}
          }
          resolve();
          return;
        }

        const active = findTimelineEntryAt(timeline, elapsed);
        if (active) {
          if (active.entry.entryIndex !== currentEntryIdx) {
            if (activeVideo) {
              activeVideo.pause();
              activeVideo.muted = true;
            }
            if (currentEntryIdx >= 0) {
              activeSlot = 1 - activeSlot;
            }
            currentEntryIdx = active.entry.entryIndex;
            const clip = active.entry.clip;

            if (!clip.isDemo) {
              activeVideo = slots[activeSlot];
              activeVideo.muted = !keepClipAudio;
              if (activeVideo.dataset.clipUrl !== clip.url) {
                loadUrlIntoVideo(activeVideo, clip.url, 6000)
                  .then(() => seekVideoElement(activeVideo, active.entry.clipStart))
                  .then(() => activeVideo.play().catch(() => {}))
                  .catch(() => {});
              } else {
                if (Math.abs(activeVideo.currentTime - active.entry.clipStart) > 0.08) {
                  activeVideo.currentTime = active.entry.clipStart;
                }
                activeVideo.play().catch(() => {});
              }
            } else {
              activeVideo = null;
            }

            // Pre-cue upcoming entry in standby slot
            const standby = slots[1 - activeSlot];
            const nextEntry = timeline.entries[currentEntryIdx + 1];
            if (nextEntry && !nextEntry.clip.isDemo) {
              loadUrlIntoVideo(standby, nextEntry.clip.url, 6000)
                .then(() => seekVideoElement(standby, nextEntry.clipStart, { waitFrame: false }))
                .catch(() => {});
            }
          }

          renderFrame(
            ctx,
            width,
            height,
            active,
            elapsed,
            active.entry.clip.isDemo ? null : activeVideo
          );
        }

        const pct = Math.min(0.98, elapsed / timeline.totalDuration);
        onProgress(pct, `Recording real-time (${elapsed.toFixed(1)}s / ${timeline.totalDuration.toFixed(1)}s)`);
        requestAnimationFrame(tick);
      };

      requestAnimationFrame(tick);
    });

    recorder.stop();
    await stopPromise;

    const isMp4 = mimeType.includes('mp4');
    const ext = isMp4 ? 'mp4' : 'webm';
    const blob = new Blob(chunks, { type: mimeType || 'video/webm' });
    triggerDownload(blob, `captionsmaker-${Date.now()}.${ext}`);
    onProgress(1, 'Done!');
    return { format: `${ext.toUpperCase()} (Recorder)` };
  } finally {
    slots.forEach((v) => destroyManagedVideo(v));
    if (audioCtx) audioCtx.close().catch(() => {});
  }
}

export async function exportVideo({ onProgress, signal }) {
  const timeline = buildTimeline();
  if (!timeline.entries.length) {
    throw new Error('Add at least one video clip (or click Try Demo Clips) before exporting.');
  }

  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }

  // Free ALL preview decoders before export so the device gives 100% decoder priority to export
  releaseAllPreviewVideos();

  const { width, height } = getCanvasDimensions(state.aspectRatio, state.exportQuality);
  const fps = Number(state.exportFps) || 30;
  const keepClipAudio = state.audioMode === 'keep';
  const wantAmbient = state.music.preset !== 'none';

  if (!keepClipAudio) {
    try {
      return await exportWithWebCodecs({
        width,
        height,
        fps,
        timeline,
        wantAmbient,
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
    wantAmbient,
    onProgress,
    signal,
  });
}
