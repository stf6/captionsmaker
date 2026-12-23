import { state, buildTimeline, findTimelineEntryAt, getCanvasDimensions } from './state.js';
import { renderFrame } from './renderer.js';
import { renderAmbientAudioBuffer } from './audio.js';
import {
  createManagedVideo,
  destroyManagedVideo,
  loadUrlIntoVideo,
  primeVideoDecoder,
  seekVideoElement,
  releaseAllPreviewVideos,
  sleep,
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
  }, 1500);
}

function formatDurationLabel(sec) {
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

async function loadMp4Muxer() {
  try {
    return await import('https://cdn.jsdelivr.net/npm/mp4-muxer@5.2.2/build/mp4-muxer.mjs');
  } catch {
    return await import('https://cdn.jsdelivr.net/npm/mp4-muxer@5.1.3/build/mp4-muxer.mjs');
  }
}

async function pickSupportedAvcConfig(width, height, fps, bitrate) {
  const codecs = [
    'avc1.64002a', // High Level 4.2 (1080p60 / 1080x1920)
    'avc1.640029', // High Level 4.1
    'avc1.640028', // High Level 4.0
    'avc1.640032', // High Level 5.0
    'avc1.4d002a', // Main Level 4.2
    'avc1.4d0028', // Main Level 4.0
    'avc1.42e02a', // Constrained Baseline Level 4.2
    'avc1.42001f', // Baseline Level 3.1 (720p)
  ];

  // Try default/hardware first, then software H.264 so Android portrait 1080x1920 never fails
  const accelModes = ['no-preference', 'prefer-software'];

  for (const hardwareAcceleration of accelModes) {
    for (const codec of codecs) {
      const cfg = {
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        hardwareAcceleration,
        avc: { format: 'avc' },
      };
      try {
        const check = await VideoEncoder.isConfigSupported(cfg);
        if (check.supported) {
          return cfg;
        }
      } catch {
        // try next
      }
    }
  }
  return null;
}

async function pickSupportedAudioCodec(numberOfChannels = 2) {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') {
    return null;
  }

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
      await sleep(8);
    }
  }

  onProgress(0.96, `Flushing ${audioCfg.muxerCodec.toUpperCase()} audio track…`);
  await audioEncoder.flush();
  audioEncoder.close();
}

// Conservative EBML WebM Duration Patcher:
// Chrome's MediaRecorder writes WebM without a Duration element, making Google Photos show 0:00.
// This patches/inserts the 8-byte float64 Duration inside the Info (0x1549A966) element.
function readEbmlVint(bytes, pos, maskFirstBit = true) {
  if (pos >= bytes.length) return null;
  const first = bytes[pos];
  if (first === 0) return null;
  let len = 1;
  let mask = 0x80;
  while ((first & mask) === 0 && len <= 8) {
    mask >>= 1;
    len += 1;
  }
  if (len > 8 || pos + len > bytes.length) return null;
  let value = maskFirstBit ? first & (mask - 1) : first;
  for (let i = 1; i < len; i++) {
    value = value * 256 + bytes[pos + i];
  }
  const unknown = maskFirstBit && value === Math.pow(2, 7 * len) - 1;
  return { value, len, unknown };
}

function encodeEbmlSize8(size) {
  const out = new Uint8Array(8);
  out[0] = 0x01;
  let v = size;
  for (let i = 7; i >= 1; i--) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  return out;
}

function patchWebmDuration(inputBytes, durationMs) {
  try {
    if (!inputBytes || !(durationMs > 0)) return inputBytes;
    // Search first 16KB for Info element ID: 0x15 0x49 0xA9 0x66
    const searchLimit = Math.min(inputBytes.length - 16, 16384);
    let infoIdPos = -1;
    for (let i = 0; i < searchLimit; i++) {
      if (
        inputBytes[i] === 0x15 &&
        inputBytes[i + 1] === 0x49 &&
        inputBytes[i + 2] === 0xa9 &&
        inputBytes[i + 3] === 0x66
      ) {
        infoIdPos = i;
        break;
      }
    }
    if (infoIdPos < 0) return inputBytes;

    const infoSizePos = infoIdPos + 4;
    const infoSizeVint = readEbmlVint(inputBytes, infoSizePos, true);
    if (!infoSizeVint || infoSizeVint.unknown) return inputBytes;

    const infoBodyStart = infoSizePos + infoSizeVint.len;
    const infoBodyEnd = infoBodyStart + infoSizeVint.value;
    if (infoBodyEnd > inputBytes.length) return inputBytes;

    // Scan children of Info for TimestampScale (0x2AD7B1) and existing Duration (0x4489)
    let timestampScaleNs = 1_000_000; // WebM default: 1ms per tick
    let existingDurBodyPos = -1;
    let existingDurBodyLen = 0;

    let p = infoBodyStart;
    while (p < infoBodyEnd) {
      const id = readEbmlVint(inputBytes, p, false);
      if (!id) break;
      const sz = readEbmlVint(inputBytes, p + id.len, true);
      if (!sz || sz.unknown) break;
      const bodyStart = p + id.len + sz.len;
      const bodyEnd = bodyStart + sz.value;
      if (bodyEnd > infoBodyEnd) break;

      if (id.value === 0x2ad7b1 && sz.value >= 1 && sz.value <= 8) {
        let scale = 0;
        for (let k = 0; k < sz.value; k++) scale = scale * 256 + inputBytes[bodyStart + k];
        if (scale > 0) timestampScaleNs = scale;
      } else if (id.value === 0x4489) {
        existingDurBodyPos = bodyStart;
        existingDurBodyLen = sz.value;
      }

      p = bodyEnd;
    }

    const durationInTicks = (durationMs * 1_000_000) / timestampScaleNs;

    // Case 1: Duration already present — patch in place
    if (existingDurBodyPos >= 0 && (existingDurBodyLen === 4 || existingDurBodyLen === 8)) {
      const copy = new Uint8Array(inputBytes);
      const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
      if (existingDurBodyLen === 8) dv.setFloat64(existingDurBodyPos, durationInTicks, false);
      else dv.setFloat32(existingDurBodyPos, durationInTicks, false);
      return copy;
    }

    // Case 2: No Duration inside Info — append 11-byte float64 Duration element
    // 0x44 0x89 (ID) + 0x88 (size 8) + 8-byte IEEE754 float64
    const durElem = new Uint8Array(11);
    durElem[0] = 0x44;
    durElem[1] = 0x89;
    durElem[2] = 0x88;
    new DataView(durElem.buffer).setFloat64(3, durationInTicks, false);

    const newInfoBodySize = infoSizeVint.value + durElem.length;
    const newInfoSizeBytes = encodeEbmlSize8(newInfoBodySize);
    const sizeDelta = newInfoSizeBytes.length - infoSizeVint.len + durElem.length;

    const out = new Uint8Array(inputBytes.length + sizeDelta);
    let cursor = 0;
    // Everything up to Info size field
    out.set(inputBytes.subarray(0, infoSizePos), cursor);
    cursor += infoSizePos;
    // New 8-byte Info size
    out.set(newInfoSizeBytes, cursor);
    cursor += newInfoSizeBytes.length;
    // Existing Info body
    out.set(inputBytes.subarray(infoBodyStart, infoBodyEnd), cursor);
    cursor += infoSizeVint.value;
    // New Duration element
    out.set(durElem, cursor);
    cursor += durElem.length;
    // Rest of file (Tracks, Clusters, etc.)
    out.set(inputBytes.subarray(infoBodyEnd), cursor);

    return out;
  } catch {
    return inputBytes;
  }
}

async function exportWithWebCodecs({ width, height, fps, timeline, wantAmbient, onProgress, signal }) {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') {
    throw new Error('WebCodecs VideoEncoder unavailable in this browser');
  }

  const bitrate =
    width * height >= 1920 * 1080 ? 8_000_000 : width * height >= 1280 * 720 ? 5_200_000 : 3_000_000;
  const videoEncoderConfig = await pickSupportedAvcConfig(width, height, fps, bitrate);
  if (!videoEncoderConfig) {
    throw new Error(`No supported H.264 WebCodecs profile for ${width}x${height} @ ${fps}fps`);
  }

  let audioCfg = null;
  let ambientBuffer = null;

  // Compute exact integer frame counts per clip segment to eliminate boundary drift
  const entryPlans = timeline.entries.map((entry) => ({
    entry,
    frameCount: Math.max(1, Math.round(entry.duration * fps)),
  }));
  const totalFrames = entryPlans.reduce((sum, p) => sum + p.frameCount, 0);
  const exactTotalDuration = totalFrames / fps;

  if (wantAmbient) {
    audioCfg = await pickSupportedAudioCodec(2);
    if (!audioCfg) {
      throw new Error('WebCodecs audio encoder unavailable for ambient track');
    }
    onProgress(0.02, 'Synthesizing meditative ambient track…');
    ambientBuffer = await renderAmbientAudioBuffer(state.music, exactTotalDuration, audioCfg.sampleRate);
  }

  onProgress(0.04, 'Loading MP4 muxer…');
  const { Muxer, ArrayBufferTarget } = await loadMp4Muxer();

  const target = new ArrayBufferTarget();
  const muxerOptions = {
    target,
    video: {
      codec: 'avc',
      width,
      height,
      frameRate: fps,
    },
    fastStart: 'in-memory',
    firstTimestampBehavior: 'offset',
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

  encoder.configure(videoEncoderConfig);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { alpha: false });

  // Fresh <video> per clip switch so Android MediaCodec never carries stale surfaces or fails mid-export
  let currentExportVideo = null;
  let currentLoadedUrl = '';
  const frameDurationUs = Math.round(1_000_000 / fps);
  let globalFrameIdx = 0;

  const swapExportDecoder = async (clipUrl, clipStart) => {
    if (currentExportVideo && currentLoadedUrl === clipUrl && currentExportVideo.readyState >= 2) {
      await seekVideoElement(currentExportVideo, clipStart, {
        forceWait: true,
        waitFrame: true,
        timeoutMs: 3000,
      });
      return currentExportVideo;
    }

    if (currentExportVideo) {
      destroyManagedVideo(currentExportVideo);
      currentExportVideo = null;
      currentLoadedUrl = '';
      // Give Android MediaCodec a brief window to release the previous hardware surface
      await sleep(45);
    }

    const attemptLoad = async () => {
      const v = createManagedVideo();
      try {
        await loadUrlIntoVideo(v, clipUrl, 12000);
        await primeVideoDecoder(v);
        await seekVideoElement(v, clipStart, {
          forceWait: true,
          waitFrame: true,
          timeoutMs: 3000,
        });
        return v;
      } catch (err) {
        destroyManagedVideo(v);
        throw err;
      }
    };

    try {
      currentExportVideo = await attemptLoad();
    } catch {
      await sleep(180);
      currentExportVideo = await attemptLoad();
    }
    currentLoadedUrl = clipUrl;
    return currentExportVideo;
  };

  try {
    for (let pIdx = 0; pIdx < entryPlans.length; pIdx++) {
      const { entry, frameCount } = entryPlans[pIdx];
      const clip = entry.clip;
      let videoReadyForClip = null;

      if (!clip.isDemo && clip.url) {
        onProgress(
          0.05 + 0.85 * (globalFrameIdx / totalFrames),
          `Opening clip ${pIdx + 1}/${entryPlans.length}…`
        );
        try {
          videoReadyForClip = await swapExportDecoder(clip.url, entry.clipStart);
        } catch {
          // If a single corrupted/unsupported clip fails to decode, keep exporting remaining clips cleanly
          videoReadyForClip = null;
        }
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

        if (!clip.isDemo && videoReadyForClip) {
          const maxSrc = Math.max(0, (videoReadyForClip.duration || clip.duration) - 0.04);
          let targetSrcTime = Math.min(entry.clipStart + localTime, maxSrc);
          if (lastRequestedSrcTime >= 0 && targetSrcTime < lastRequestedSrcTime) {
            targetSrcTime = lastRequestedSrcTime;
          }
          lastRequestedSrcTime = targetSrcTime;

          if (f > 0) {
            await seekVideoElement(videoReadyForClip, targetSrcTime, {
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
          clip.isDemo ? null : videoReadyForClip
        );

        const frame = new VideoFrame(canvas, {
          timestamp: Math.round((globalFrameIdx * 1_000_000) / fps),
          duration: frameDurationUs,
        });

        // Clean keyframe on every clip cut (f === 0) and every 2 seconds
        const keyFrame = f === 0 || globalFrameIdx % (fps * 2) === 0;
        encoder.encode(frame, { keyFrame });
        frame.close();

        globalFrameIdx += 1;

        while (encoder.encodeQueueSize > 6) {
          await sleep(10);
        }

        if (globalFrameIdx % 2 === 0 || globalFrameIdx === totalFrames) {
          onProgress(
            0.05 + 0.85 * (globalFrameIdx / totalFrames),
            `Encoding MP4 (${pIdx + 1}/${entryPlans.length}) • ${globalFrameIdx}/${totalFrames}`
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

    onProgress(0.98, 'Finalizing MP4 with duration index…');
    muxer.finalize();

    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    triggerDownload(blob, `captionsmaker-${Date.now()}.mp4`);
    onProgress(1, 'Done!');
    return {
      format:
        ambientBuffer && audioCfg
          ? `MP4 (${formatDurationLabel(exactTotalDuration)}, H.264 + ${audioCfg.muxerCodec.toUpperCase()})`
          : `MP4 (${formatDurationLabel(exactTotalDuration)}, H.264)`,
    };
  } catch (err) {
    try {
      if (encoder.state !== 'closed') encoder.close();
    } catch {
      // ignore
    }
    throw err;
  } finally {
    if (currentExportVideo) {
      destroyManagedVideo(currentExportVideo);
      currentExportVideo = null;
    }
  }
}

function pickRecorderMimeType() {
  // Prefer WebM in MediaRecorder fallback so our EBML duration patcher writes the real duration
  // (Chrome's MediaRecorder video/mp4 writes fragmented MP4 with duration 0:00 in Google Photos).
  const candidates = [
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm;codecs=vp9',
    'video/webm;codecs=vp8',
    'video/webm',
    'video/mp4',
  ];
  for (const type of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(type)) {
      return type;
    }
  }
  return '';
}

async function exportWithMediaRecorder({
  width,
  height,
  fps,
  timeline,
  keepClipAudio,
  wantAmbient,
  fallbackReason,
  onProgress,
  signal,
}) {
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

  try {
    const first = timeline.entries[0];
    if (first && !first.clip.isDemo) {
      await loadUrlIntoVideo(slots[0], first.clip.url, 10000);
      await primeVideoDecoder(slots[0]);
      await seekVideoElement(slots[0], first.clipStart, { forceWait: true, waitFrame: true });
    }
    const second = timeline.entries[1];
    if (second && !second.clip.isDemo) {
      loadUrlIntoVideo(slots[1], second.clip.url, 10000)
        .then(() => seekVideoElement(slots[1], second.clipStart, { waitFrame: false }))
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
                loadUrlIntoVideo(activeVideo, clip.url, 8000)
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

            const standby = slots[1 - activeSlot];
            const nextEntry = timeline.entries[currentEntryIdx + 1];
            if (nextEntry && !nextEntry.clip.isDemo) {
              loadUrlIntoVideo(standby, nextEntry.clip.url, 8000)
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

        const pct = Math.min(0.96, elapsed / timeline.totalDuration);
        onProgress(pct, `Recording real-time (${elapsed.toFixed(1)}s / ${timeline.totalDuration.toFixed(1)}s)`);
        requestAnimationFrame(tick);
      };

      requestAnimationFrame(tick);
    });

    recorder.stop();
    await stopPromise;

    const actualDurationMs = Math.max(200, Math.round(timeline.totalDuration * 1000));
    const isWebm = !mimeType || mimeType.includes('webm');
    let finalBlob = new Blob(chunks, { type: mimeType || 'video/webm' });

    if (isWebm) {
      onProgress(0.98, 'Writing WebM duration header…');
      const rawBuf = await finalBlob.arrayBuffer();
      const patched = patchWebmDuration(new Uint8Array(rawBuf), actualDurationMs);
      finalBlob = new Blob([patched], { type: mimeType || 'video/webm' });
    }

    const ext = isWebm ? 'webm' : 'mp4';
    triggerDownload(finalBlob, `captionsmaker-${Date.now()}.${ext}`);
    onProgress(1, 'Done!');
    const reasonNote = fallbackReason ? ` — ${fallbackReason}` : '';
    return {
      format: `${ext.toUpperCase()} (${formatDurationLabel(timeline.totalDuration)}, Recorder${reasonNote})`,
    };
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
  await sleep(60);

  const { width, height } = getCanvasDimensions(state.aspectRatio, state.exportQuality);
  const fps = Number(state.exportFps) || 30;
  const keepClipAudio = state.audioMode === 'keep';
  const wantAmbient = state.music.preset !== 'none';

  let fallbackReason = '';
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
      fallbackReason = err?.message || 'WebCodecs fallback';
      console.warn('[CaptionsMaker] WebCodecs fallback:', err);
      onProgress(0.02, `Fallback (${fallbackReason})…`);
    }
  }

  return await exportWithMediaRecorder({
    width,
    height,
    fps,
    timeline,
    keepClipAudio,
    wantAmbient,
    fallbackReason,
    onProgress,
    signal,
  });
}
