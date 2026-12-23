import {
  state,
  DEFAULT_PRIMARY,
  DEFAULT_ACCENT,
  getCanvasDimensions,
  parseCaptionSegments,
  getEffectiveTrim,
  buildTimeline,
  findTimelineEntryAt,
} from './state.js?v=9';
import { renderFrame, drawDemoBackground, drawVideoCover } from './renderer.js?v=9';
import { exportVideo } from './exporter.js?v=9';
import { inspectVideoFile } from './inspector.js?v=9';
import { ensureFocusEmojiLoaded, extractPrimaryEmoji } from './focusPoint.js?v=9';
import {
  isOpfsSupported,
  clearOpfsCache,
  removeOpfsFile,
  stageFileToOpfs,
  looksLikeAndroidPhotoPickerFile,
} from './storage.js?v=9';
import {
  probeVideoClip,
  releaseProbeVideo,
  loadUrlIntoVideo,
  seekVideoElement,
  getActiveSlotIndex,
  getStandbySlotIndex,
  getPreviewSlotVideo,
  getActivePreviewVideo,
  getStandbyPreviewVideo,
  resetPreviewSlot,
  cancelSlotJobs,
  isSlotTokenCurrent,
  swapPreviewSlots,
  pauseAllPreviewVideos,
  releaseAllPreviewVideos,
  sleep,
} from './videoPool.js?v=9';
import {
  loadCustomAudioFile,
  hasCustomAudioBuffer,
  startLiveAmbient,
  stopLiveAmbient,
  updateLiveAmbientVolume,
} from './audio.js?v=9';

const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv|ogv|3gp|avi)$/i;
const MAX_PLAYBACK_STALL_MS = 550;
const MAX_SWITCH_BLOCK_MS = 1400;

const els = {
  aspectRatio: document.getElementById('aspectRatio'),
  previewQuality: document.getElementById('previewQuality'),
  loadDemoBtn: document.getElementById('loadDemoBtn'),
  exportBtn: document.getElementById('exportBtn'),

  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  galleryInput: document.getElementById('galleryInput'),
  browseBtn: document.getElementById('browseBtn'),
  galleryBtn: document.getElementById('galleryBtn'),
  opfsCacheToggle: document.getElementById('opfsCacheToggle'),
  clipCountBadge: document.getElementById('clipCountBadge'),
  clearAllClipsBtn: document.getElementById('clearAllClipsBtn'),
  clipBatchBar: document.getElementById('clipBatchBar'),
  dupAllClipsBtn: document.getElementById('dupAllClipsBtn'),
  fillCaptionsBtn: document.getElementById('fillCaptionsBtn'),
  spreadTrimsBtn: document.getElementById('spreadTrimsBtn'),
  shuffleClipsBtn: document.getElementById('shuffleClipsBtn'),
  clipList: document.getElementById('clipList'),

  diagBox: document.getElementById('diagBox'),
  diagSummary: document.getElementById('diagSummary'),
  diagLog: document.getElementById('diagLog'),
  copyDiagBtn: document.getElementById('copyDiagBtn'),
  clearDiagBtn: document.getElementById('clearDiagBtn'),
  removeFlaggedBtn: document.getElementById('removeFlaggedBtn'),

  autoTrimEnabled: document.getElementById('autoTrimEnabled'),
  globalTrimNumber: document.getElementById('globalTrimNumber'),
  globalTrimSlider: document.getElementById('globalTrimSlider'),
  loopClipsToggle: document.getElementById('loopClipsToggle'),
  applyAllTrimBtn: document.getElementById('applyAllTrimBtn'),

  previewCanvas: document.getElementById('previewCanvas'),
  previewResBadge: document.getElementById('previewResBadge'),
  totalDurationBadge: document.getElementById('totalDurationBadge'),
  playPauseBtn: document.getElementById('playPauseBtn'),
  timelineScrubber: document.getElementById('timelineScrubber'),
  timeDisplay: document.getElementById('timeDisplay'),

  exportFps: document.getElementById('exportFps'),
  exportQuality: document.getElementById('exportQuality'),
  audioMode: document.getElementById('audioMode'),
  exportOverlay: document.getElementById('exportOverlay'),
  exportStatusTitle: document.getElementById('exportStatusTitle'),
  exportStatusDetail: document.getElementById('exportStatusDetail'),
  exportProgressBar: document.getElementById('exportProgressBar'),
  exportPercentText: document.getElementById('exportPercentText'),
  cancelExportBtn: document.getElementById('cancelExportBtn'),

  captionInput: document.getElementById('captionInput'),
  splitMode: document.getElementById('splitMode'),
  textCase: document.getElementById('textCase'),
  segmentCountBadge: document.getElementById('segmentCountBadge'),
  allWhiteBtn: document.getElementById('allWhiteBtn'),
  altPinkBtn: document.getElementById('altPinkBtn'),
  colorSwatches: document.getElementById('colorSwatches'),
  customColorPicker: document.getElementById('customColorPicker'),
  wordChips: document.getElementById('wordChips'),

  fontFamily: document.getElementById('fontFamily'),
  fontWeight: document.getElementById('fontWeight'),
  fontSize: document.getElementById('fontSize'),
  fontSizeVal: document.getElementById('fontSizeVal'),
  posY: document.getElementById('posY'),
  posYVal: document.getElementById('posYVal'),
  shadowStrength: document.getElementById('shadowStrength'),
  shadowStrengthVal: document.getElementById('shadowStrengthVal'),
  letterSpacing: document.getElementById('letterSpacing'),
  letterSpacingVal: document.getElementById('letterSpacingVal'),
  popAnimToggle: document.getElementById('popAnimToggle'),
  dimBgToggle: document.getElementById('dimBgToggle'),

  focusEnabled: document.getElementById('focusEnabled'),
  focusMode: document.getElementById('focusMode'),
  focusEmojiInput: document.getElementById('focusEmojiInput'),
  focusEmojiRow: document.getElementById('focusEmojiRow'),
  emojiQuickBar: document.getElementById('emojiQuickBar'),
  focusSize: document.getElementById('focusSize'),
  focusSizeVal: document.getElementById('focusSizeVal'),
  focusCaptionGap: document.getElementById('focusCaptionGap'),
  focusCaptionGapVal: document.getElementById('focusCaptionGapVal'),
  focusPulse: document.getElementById('focusPulse'),
  focusGlow: document.getElementById('focusGlow'),
  focusGlowColor: document.getElementById('focusGlowColor'),

  overlayType: document.getElementById('overlayType'),
  overlayBlend: document.getElementById('overlayBlend'),
  overlayOpacity: document.getElementById('overlayOpacity'),
  overlayOpacityVal: document.getElementById('overlayOpacityVal'),
  overlaySpeed: document.getElementById('overlaySpeed'),
  overlaySpeedVal: document.getElementById('overlaySpeedVal'),
  overlayDensity: document.getElementById('overlayDensity'),
  overlayDensityVal: document.getElementById('overlayDensityVal'),
  overlayColor: document.getElementById('overlayColor'),
  overlayReverse: document.getElementById('overlayReverse'),

  musicPreset: document.getElementById('musicPreset'),
  musicVolume: document.getElementById('musicVolume'),
  musicVolumeVal: document.getElementById('musicVolumeVal'),
  musicFadeToggle: document.getElementById('musicFadeToggle'),
  customAudioBtn: document.getElementById('customAudioBtn'),
  customAudioInput: document.getElementById('customAudioInput'),
  customAudioLabel: document.getElementById('customAudioLabel'),
  auditionMusicBtn: document.getElementById('auditionMusicBtn'),

  toast: document.getElementById('toast'),
};

const previewCtx = els.previewCanvas.getContext('2d');

const lastVideoCanvas = document.createElement('canvas');
const lastVideoCtx = lastVideoCanvas.getContext('2d');
let hasLastVideoFrame = false;

let rafId = null;
let lastFramePerf = 0;
let playbackEpoch = 0;
let playingEntryIndex = -1;
let playingVideoEl = null;
let standbyTargetEntryIdx = -1;
let standbyReadyEntryIdx = -1;
let standbyReadyPromise = null;
let preCueTimer = null;
let isSwitchingClip = false;
let switchStartedPerf = 0;
let stallAccumMs = 0;
let previewRenderSeq = 0;
let isImporting = false;
let toastTimer = null;
let exportAbortController = null;
let isAuditioningMusic = false;

const diagnosticEntries = [];

function showToast(msg, durationMs = 4500) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  if (durationMs > 0) {
    toastTimer = setTimeout(() => els.toast.classList.add('hidden'), durationMs);
  }
}

function addDiagnostic(line) {
  const ts = new Date().toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
  diagnosticEntries.push(`[${ts}] ${line}`);
  if (diagnosticEntries.length > 100) diagnosticEntries.shift();
  renderDiagnostics();
}

function renderDiagnostics() {
  if (!els.diagBox || !els.diagLog) return;
  const flaggedCount = state.clips.filter((c) => Boolean(c.decodeWarning)).length;
  if (diagnosticEntries.length === 0 && flaggedCount === 0) {
    els.diagBox.classList.add('hidden');
    return;
  }
  els.diagBox.classList.remove('hidden');
  if (els.diagSummary) {
    els.diagSummary.textContent = `Diagnostics (${diagnosticEntries.length} note${diagnosticEntries.length === 1 ? '' : 's'}${flaggedCount ? ` • ${flaggedCount} flagged` : ''})`;
  }
  if (els.removeFlaggedBtn) {
    els.removeFlaggedBtn.disabled = flaggedCount === 0;
  }
  els.diagLog.textContent = diagnosticEntries.join('\n');
}

function updateCanvasSize() {
  const { width, height } = getCanvasDimensions(state.aspectRatio, state.previewQuality);
  els.previewCanvas.width = width;
  els.previewCanvas.height = height;
  lastVideoCanvas.width = width;
  lastVideoCanvas.height = height;
  hasLastVideoFrame = false;
  if (els.previewResBadge) {
    els.previewResBadge.textContent = `Edit: ${width}×${height}`;
  }
}

function snapshotVideoFrame(videoEl) {
  if (!videoEl || videoEl._discarded || videoEl.readyState < 2 || !videoEl.videoWidth) return;
  const ok = drawVideoCover(lastVideoCtx, videoEl, lastVideoCanvas.width, lastVideoCanvas.height);
  if (ok) hasLastVideoFrame = true;
}

function drawPreviewWithHold(active, time, videoEl) {
  const onEmojiLoaded = () => {
    if (!state.isPlaying) renderCurrentPreview(false);
  };
  if (videoEl && !videoEl._discarded && !videoEl.seeking && videoEl.readyState >= 2) {
    snapshotVideoFrame(videoEl);
  }
  renderFrame(previewCtx, els.previewCanvas.width, els.previewCanvas.height, active, time, videoEl, {
    fallbackVideoCanvas: hasLastVideoFrame ? lastVideoCanvas : null,
    onEmojiLoaded,
  });
}

function stopAuditionMusic() {
  if (isAuditioningMusic) {
    isAuditioningMusic = false;
    stopLiveAmbient();
    if (els.auditionMusicBtn) els.auditionMusicBtn.textContent = 'Test Audio';
  }
}

function stopPlayback() {
  playbackEpoch += 1;
  state.isPlaying = false;
  isSwitchingClip = false;
  switchStartedPerf = 0;
  stallAccumMs = 0;
  clearTimeout(preCueTimer);
  preCueTimer = null;
  els.playPauseBtn.textContent = 'Play';
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  pauseAllPreviewVideos();
  playingVideoEl = null;
  playingEntryIndex = -1;
  standbyTargetEntryIdx = -1;
  standbyReadyEntryIdx = -1;
  standbyReadyPromise = null;
  stopLiveAmbient();
  if (isAuditioningMusic) {
    isAuditioningMusic = false;
    if (els.auditionMusicBtn) els.auditionMusicBtn.textContent = 'Test Audio';
  }
}

function updateTimelineReadout(timeline) {
  const total = timeline.totalDuration;
  els.totalDurationBadge.textContent = `${total.toFixed(1)}s total`;
  els.timelineScrubber.max = total > 0 ? total.toFixed(3) : '1';
  els.timelineScrubber.value = Math.min(state.currentTime, total).toFixed(3);
  els.timeDisplay.textContent = `${Math.min(state.currentTime, total).toFixed(1)}s / ${total.toFixed(1)}s`;
}

async function loadSlotSafe(slotIndex, url, targetTime, { waitFrame = true, timeoutMs = 4500 } = {}) {
  const token = cancelSlotJobs(slotIndex);
  let v = getPreviewSlotVideo(slotIndex);

  try {
    await loadUrlIntoVideo(v, url, timeoutMs);
    if (!isSlotTokenCurrent(slotIndex, token)) return null;
  } catch {
    if (!isSlotTokenCurrent(slotIndex, token)) return null;
    v = resetPreviewSlot(slotIndex);
    const retryToken = cancelSlotJobs(slotIndex);
    await sleep(90);
    if (!isSlotTokenCurrent(slotIndex, retryToken)) return null;
    await loadUrlIntoVideo(v, url, timeoutMs);
    if (!isSlotTokenCurrent(slotIndex, retryToken)) return null;
    await seekVideoElement(v, targetTime, {
      forceWait: false,
      waitFrame,
      timeoutMs: Math.min(2200, timeoutMs),
      postSeekWaitMs: 200,
    });
    if (!isSlotTokenCurrent(slotIndex, retryToken)) return null;
    return v;
  }

  await seekVideoElement(v, targetTime, {
    forceWait: false,
    waitFrame,
    timeoutMs: Math.min(2200, timeoutMs),
    postSeekWaitMs: 200,
  });
  if (!isSlotTokenCurrent(slotIndex, token)) return null;

  return v;
}

async function renderCurrentPreview(shouldSeekVideo = true) {
  const seq = ++previewRenderSeq;
  const timeline = buildTimeline();
  updateTimelineReadout(timeline);

  if (!timeline.entries.length) {
    hasLastVideoFrame = false;
    drawPreviewWithHold(null, state.currentTime, null);
    highlightActiveClipCard(null);
    return;
  }

  const active = findTimelineEntryAt(timeline, state.currentTime);
  if (!active) return;

  let activeVideo = null;
  if (!active.entry.clip.isDemo && active.entry.clip.url) {
    const slotIdx = getActiveSlotIndex();
    activeVideo = getActivePreviewVideo();
    if (shouldSeekVideo) {
      try {
        const loaded = await loadSlotSafe(
          slotIdx,
          active.entry.clip.url,
          active.entry.clipStart + active.localTime,
          { waitFrame: true, timeoutMs: 6000 }
        );
        if (seq !== previewRenderSeq) return;
        activeVideo = loaded || activeVideo;
      } catch (err) {
        activeVideo = null;
        if (seq === previewRenderSeq) {
          addDiagnostic(
            `Preview load failed on "${active.entry.clip.name}" [${active.entry.clip.codec || 'Unknown'}]: ${err?.message || 'decode error'}`
          );
        }
      }
    }
  }

  drawPreviewWithHold(active, state.currentTime, activeVideo);
  highlightActiveClipCard(active.entry.clip.id);
}

function highlightActiveClipCard(clipId) {
  const cards = els.clipList.querySelectorAll('.clip-card');
  cards.forEach((card) => {
    card.classList.toggle('active-clip', card.dataset.clipId === clipId);
  });
}

function schedulePreCueNextEntry(timeline, currentEntryIdx, epoch) {
  clearTimeout(preCueTimer);
  standbyTargetEntryIdx = -1;
  standbyReadyEntryIdx = -1;
  standbyReadyPromise = null;

  if (!timeline.entries.length || epoch !== playbackEpoch) return;
  const nextIdx = (currentEntryIdx + 1) % timeline.entries.length;
  const nextEntry = timeline.entries[nextIdx];
  if (!nextEntry || nextEntry.clip.isDemo || !nextEntry.clip.url) {
    return;
  }

  const currentDurMs = (timeline.entries[currentEntryIdx]?.duration || 1.0) * 1000;
  const delayMs = currentDurMs > 450 ? 130 : 35;

  preCueTimer = setTimeout(() => {
    if (!state.isPlaying || epoch !== playbackEpoch) return;
    standbyTargetEntryIdx = nextIdx;
    const standbySlotIdx = getStandbySlotIndex();
    const standby = getStandbyPreviewVideo();
    standby.pause();
    standby.muted = true;

    standbyReadyPromise = loadSlotSafe(standbySlotIdx, nextEntry.clip.url, nextEntry.clipStart, {
      waitFrame: true,
      timeoutMs: 3200,
    })
      .then((loaded) => {
        if (
          loaded &&
          state.isPlaying &&
          epoch === playbackEpoch &&
          standbyTargetEntryIdx === nextIdx &&
          !loaded._discarded &&
          loaded.readyState >= 2 &&
          loaded.videoWidth > 0 &&
          !loaded.error
        ) {
          standbyReadyEntryIdx = nextIdx;
        }
        return loaded;
      })
      .catch(() => null);
  }, delayMs);
}

function trySyncSwapToEntry(timeline, active, epoch) {
  const entry = active.entry;
  const clip = entry.clip;
  if (clip.isDemo || !clip.url) return false;
  if (standbyReadyEntryIdx !== entry.entryIndex) return false;

  const standby = getStandbyPreviewVideo();
  if (
    !standby ||
    standby._discarded ||
    standby.error ||
    standby.dataset.clipUrl !== clip.url ||
    standby.readyState < 2 ||
    !standby.videoWidth
  ) {
    return false;
  }

  playingEntryIndex = entry.entryIndex;
  stallAccumMs = 0;
  highlightActiveClipCard(clip.id);

  const targetVideo = swapPreviewSlots();
  playingVideoEl = targetVideo;
  playingVideoEl.muted = state.audioMode === 'mute';
  playingVideoEl.play().catch(() => {});

  schedulePreCueNextEntry(timeline, entry.entryIndex, epoch);
  return true;
}

async function activatePlaybackEntry(timeline, active, epoch) {
  const entry = active.entry;
  const clip = entry.clip;
  playingEntryIndex = entry.entryIndex;
  stallAccumMs = 0;
  highlightActiveClipCard(clip.id);

  if (clip.isDemo || !clip.url) {
    pauseAllPreviewVideos();
    playingVideoEl = null;
    schedulePreCueNextEntry(timeline, entry.entryIndex, epoch);
    return;
  }

  isSwitchingClip = true;
  switchStartedPerf = performance.now();

  try {
    const standby = getStandbyPreviewVideo();
    let targetVideo = null;

    if (standbyTargetEntryIdx === entry.entryIndex && standby.dataset.clipUrl === clip.url) {
      if (standbyReadyPromise) {
        await Promise.race([standbyReadyPromise, new Promise((r) => setTimeout(r, 850))]);
      }
      if (!state.isPlaying || epoch !== playbackEpoch) return;
      if (!standby._discarded && standby.readyState >= 2 && standby.videoWidth > 0 && !standby.error) {
        targetVideo = swapPreviewSlots();
      }
    }

    if (!targetVideo) {
      pauseAllPreviewVideos();
      const activeIdx = getActiveSlotIndex();
      try {
        targetVideo = await loadSlotSafe(
          activeIdx,
          clip.url,
          entry.clipStart + active.localTime,
          { waitFrame: true, timeoutMs: 2800 }
        );
      } catch (err) {
        targetVideo = null;
        if (!clip._loggedPlaybackError) {
          clip._loggedPlaybackError = true;
          clip.decodeWarning = clip.decodeWarning || err?.message || 'Playback decode failed';
          addDiagnostic(
            `Playback failed on "${clip.name}" [${clip.codec || 'Unknown'}]: ${err?.message || 'decode error'}`
          );
          renderClipList();
        }
      }
      if (!state.isPlaying || epoch !== playbackEpoch) return;
    }

    playingVideoEl = targetVideo;
    if (playingVideoEl && !playingVideoEl._discarded && !playingVideoEl.error && playingVideoEl.readyState >= 2) {
      playingVideoEl.muted = state.audioMode === 'mute';
      const desired = entry.clipStart + active.localTime;
      if (Math.abs(playingVideoEl.currentTime - desired) > 0.14) {
        await seekVideoElement(playingVideoEl, desired, {
          forceWait: false,
          waitFrame: false,
          timeoutMs: 600,
          postSeekWaitMs: 90,
        });
        if (!state.isPlaying || epoch !== playbackEpoch) return;
      }
      playingVideoEl.play().catch(() => {});
    }

    schedulePreCueNextEntry(timeline, entry.entryIndex, epoch);
  } finally {
    if (epoch === playbackEpoch) {
      isSwitchingClip = false;
      switchStartedPerf = 0;
      lastFramePerf = performance.now();
    }
  }
}

async function startPlayback() {
  const timeline = buildTimeline();
  if (!timeline.entries.length) {
    showToast('Upload video clips or click "Try Demo Clips" first.');
    return;
  }

  stopAuditionMusic();

  if (state.focus.enabled && state.focus.mode === 'emoji') {
    await ensureFocusEmojiLoaded(state.focus.emoji).catch(() => null);
  }

  if (state.currentTime >= timeline.totalDuration - 0.04) {
    state.currentTime = 0;
  }

  playbackEpoch += 1;
  const epoch = playbackEpoch;
  state.isPlaying = true;
  els.playPauseBtn.textContent = 'Pause';
  playingEntryIndex = -1;
  standbyTargetEntryIdx = -1;
  standbyReadyEntryIdx = -1;
  standbyReadyPromise = null;
  stallAccumMs = 0;

  const initialActive = findTimelineEntryAt(timeline, state.currentTime);
  if (initialActive) {
    await activatePlaybackEntry(timeline, initialActive, epoch);
    if (!state.isPlaying || epoch !== playbackEpoch) return;
  }

  if (state.music.preset !== 'none') {
    const remaining = Math.max(2, timeline.totalDuration - state.currentTime);
    startLiveAmbient(state.music, remaining + 2);
  }

  lastFramePerf = performance.now();

  const step = (now) => {
    if (!state.isPlaying || epoch !== playbackEpoch) return;
    const dtMs = Math.min(60, Math.max(0, now - lastFramePerf));
    const rawDt = dtMs / 1000;
    lastFramePerf = now;

    const tl = buildTimeline();
    if (!tl.entries.length) {
      stopPlayback();
      return;
    }

    if (isSwitchingClip && switchStartedPerf > 0 && now - switchStartedPerf > MAX_SWITCH_BLOCK_MS) {
      isSwitchingClip = false;
      switchStartedPerf = 0;
    }

    const videoBroken = Boolean(playingVideoEl && (playingVideoEl._discarded || playingVideoEl.error));
    const videoBuffering =
      !videoBroken &&
      (isSwitchingClip || Boolean(playingVideoEl && (playingVideoEl.seeking || playingVideoEl.readyState < 2)));

    if (videoBuffering && stallAccumMs < MAX_PLAYBACK_STALL_MS) {
      stallAccumMs += dtMs;
    } else {
      if (!videoBuffering) stallAccumMs = 0;
      state.currentTime += rawDt;
    }

    if (state.currentTime >= tl.totalDuration) {
      state.currentTime = 0;
      playingEntryIndex = -1;
      stallAccumMs = 0;
      if (state.music.preset !== 'none') {
        startLiveAmbient(state.music, tl.totalDuration + 2);
      }
    }

    const active = findTimelineEntryAt(tl, state.currentTime);
    if (active) {
      if (active.entry.entryIndex !== playingEntryIndex && !isSwitchingClip) {
        if (!trySyncSwapToEntry(tl, active, epoch)) {
          activatePlaybackEntry(tl, active, epoch);
        }
      }

      const activeVidValid =
        !active.entry.clip.isDemo &&
        playingVideoEl &&
        !playingVideoEl._discarded &&
        !playingVideoEl.error &&
        !playingVideoEl.seeking &&
        playingVideoEl.readyState >= 2;

      drawPreviewWithHold(active, state.currentTime, activeVidValid ? playingVideoEl : null);
      updateTimelineReadout(tl);
    }

    rafId = requestAnimationFrame(step);
  };

  rafId = requestAnimationFrame(step);
}

// ---------- Smart Clip Duplication & Trim-Spread Helpers ----------
function getClipSourceKey(clip) {
  if (clip.sourceKey) return clip.sourceKey;
  if (clip.isDemo) return `demo:${clip.baseName || clip.name}`;
  return clip.url || clip.id;
}

function getClipBaseName(clip) {
  return clip.baseName || clip.name.replace(/\s+#\d+$/, '').replace(/\s+\(copy\)$/i, '');
}

function computeSmartNextTrimStart(origClip, existingClips) {
  const { trimStart, trimDuration, maxStart } = getEffectiveTrim(origClip);
  if (maxStart <= 0.05) return 0;

  const srcKey = getClipSourceKey(origClip);
  const usedStarts = existingClips
    .filter((c) => getClipSourceKey(c) === srcKey)
    .map((c) => c.trimStart || 0);

  // First try stepping forward by 1 window length from the original clip
  const stepCandidate = Number((trimStart + trimDuration).toFixed(2));
  const overlaps = (pos) => usedStarts.some((u) => Math.abs(u - pos) < trimDuration * 0.72);

  if (stepCandidate <= maxStart && !overlaps(stepCandidate)) {
    return stepCandidate;
  }

  // Otherwise scan evenly across [0, maxStart] for the first non-overlapping window
  const step = Math.max(0.2, trimDuration);
  for (let pos = 0; pos <= maxStart + 0.001; pos += step) {
    const rounded = Number(Math.min(pos, maxStart).toFixed(2));
    if (!overlaps(rounded)) return rounded;
  }

  // If the entire clip is already densely covered, pick the midpoint of the largest gap
  const sorted = [...usedStarts].sort((a, b) => a - b);
  let bestPos = Number(((trimStart + trimDuration) % Math.max(0.1, maxStart)).toFixed(2));
  let bestGap = -1;

  if (sorted.length > 0) {
    if (sorted[0] > bestGap) {
      bestGap = sorted[0];
      bestPos = 0;
    }
    for (let i = 0; i < sorted.length - 1; i++) {
      const gap = sorted[i + 1] - sorted[i];
      if (gap > bestGap) {
        bestGap = gap;
        bestPos = Number(((sorted[i] + sorted[i + 1]) / 2).toFixed(2));
      }
    }
    if (maxStart - sorted[sorted.length - 1] > bestGap) {
      bestPos = Number(maxStart.toFixed(2));
    }
  }

  return Math.min(Math.max(0, bestPos), Number(maxStart.toFixed(2)));
}

function createClipCopy(orig, trimStartOverride, copyNum) {
  const baseName = getClipBaseName(orig);
  const srcKey = getClipSourceKey(orig);
  // Share the exact same Blob URL & OPFS cacheKey (zero extra RAM/disk, instant duplicate!)
  return {
    ...orig,
    id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    sourceKey: srcKey,
    baseName,
    name: `${baseName} #${copyNum}`,
    trimStart: trimStartOverride,
    _loggedPlaybackError: false,
  };
}

function getNextCopyNumber(origClip, clipsArr) {
  const srcKey = getClipSourceKey(origClip);
  const count = clipsArr.filter((c) => getClipSourceKey(c) === srcKey).length;
  return count + 1;
}

function duplicateClip(index, count = 1) {
  const orig = state.clips[index];
  if (!orig) return;
  stopPlayback();

  let anchor = orig;
  const inserted = [];
  const tempPool = [...state.clips];

  for (let k = 0; k < count; k++) {
    const nextStart = computeSmartNextTrimStart(anchor, tempPool);
    const copyNum = getNextCopyNumber(orig, tempPool);
    const copy = createClipCopy(orig, nextStart, copyNum);
    inserted.push(copy);
    tempPool.push(copy);
    anchor = copy;
  }

  state.clips.splice(index + 1, 0, ...inserted);
  renderClipList();

  // Jump preview to the first newly created copy so user immediately sees its new trim window
  const tl = buildTimeline();
  const targetEntry = tl.entries.find((e) => e.clipIndex === index + 1);
  if (targetEntry) {
    state.currentTime = targetEntry.startTime;
  }
  renderCurrentPreview(true);

  if (count === 1) {
    showToast(`Duplicated "${getClipBaseName(orig)}" → starts at ${inserted[0].trimStart.toFixed(1)}s`);
  } else {
    showToast(`Added ${count} copies of "${getClipBaseName(orig)}" with staggered trim windows!`);
  }
}

function duplicateAllClips() {
  if (!state.clips.length) return;
  stopPlayback();

  const snapshot = [...state.clips];
  const tempPool = [...state.clips];
  const added = [];

  snapshot.forEach((orig) => {
    const nextStart = computeSmartNextTrimStart(orig, tempPool);
    const copyNum = getNextCopyNumber(orig, tempPool);
    const copy = createClipCopy(orig, nextStart, copyNum);
    added.push(copy);
    tempPool.push(copy);
  });

  state.clips.push(...added);
  renderClipList();
  renderCurrentPreview(false);
  showToast(`Duplicated all ${snapshot.length} clips → ${state.clips.length} total (with shifted trim windows)!`);
}

function fillClipsToMatchCaptions() {
  if (!state.clips.length) return;
  const { segments } = parseCaptionSegments();
  if (segments.length <= state.clips.length) {
    showToast(`You already have ${state.clips.length} clips for ${segments.length} caption segments.`);
    return;
  }

  stopPlayback();
  const baseClips = [...state.clips];
  const needed = segments.length - state.clips.length;
  const tempPool = [...state.clips];
  const added = [];

  for (let i = 0; i < needed; i++) {
    const orig = baseClips[i % baseClips.length];
    const nextStart = computeSmartNextTrimStart(orig, tempPool);
    const copyNum = getNextCopyNumber(orig, tempPool);
    const copy = createClipCopy(orig, nextStart, copyNum);
    added.push(copy);
    tempPool.push(copy);
  }

  state.clips.push(...added);
  renderClipList();
  renderCurrentPreview(false);
  showToast(`Expanded to ${state.clips.length} individually trimmable clips to match your ${segments.length} caption segments!`);
}

function spreadDuplicateTrims() {
  if (!state.clips.length) return;
  stopPlayback();

  // Group clips by source video and evenly spread trimStart across each video's full length
  const groups = new Map();
  state.clips.forEach((clip) => {
    const key = getClipSourceKey(clip);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(clip);
  });

  let updated = 0;
  groups.forEach((group) => {
    if (group.length === 1) {
      const c = group[0];
      const { maxStart } = getEffectiveTrim(c);
      if (maxStart > 0.2) {
        c.trimStart = Number((Math.random() * maxStart).toFixed(2));
        updated += 1;
      }
      return;
    }

    group.forEach((c, idx) => {
      const { maxStart } = getEffectiveTrim(c);
      const frac = group.length > 1 ? idx / (group.length - 1) : 0;
      c.trimStart = Number((frac * maxStart).toFixed(2));
      updated += 1;
    });
  });

  renderClipList();
  renderCurrentPreview(true);
  showToast(`Spread trim windows evenly across all ${updated} clips!`);
}

function shuffleClipsNoAdjacent() {
  if (state.clips.length < 2) return;
  stopPlayback();

  // Fisher-Yates shuffle first
  const pool = [...state.clips];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }

  // Greedily pick next clip with a different sourceKey than previous whenever possible
  const result = [];
  while (pool.length > 0) {
    const prevKey = result.length > 0 ? getClipSourceKey(result[result.length - 1]) : null;
    const diffIdx = prevKey ? pool.findIndex((c) => getClipSourceKey(c) !== prevKey) : 0;
    const pickIdx = diffIdx >= 0 ? diffIdx : 0;
    result.push(pool.splice(pickIdx, 1)[0]);
  }

  state.clips = result;
  state.currentTime = 0;
  renderClipList();
  renderCurrentPreview(true);
  showToast('Shuffled clip order (avoiding back-to-back repeats)!');
}

// ---------- Caption Word Chips ----------
function renderWordChips() {
  const { words, segments } = parseCaptionSegments();
  els.segmentCountBadge.textContent = `${segments.length} segment${segments.length === 1 ? '' : 's'}`;
  els.wordChips.innerHTML = '';

  if (!words.length) {
    els.wordChips.innerHTML = '<span class="hint">Type or paste captions above to style each word.</span>';
    return;
  }

  words.forEach((word) => {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'word-chip';
    chip.style.color = word.color;
    chip.title = `Segment #${word.segmentIndex + 1} — Click to change color`;

    const dot = document.createElement('span');
    dot.className = 'chip-dot';
    dot.style.background = word.color;

    const label = document.createElement('span');
    label.textContent = word.display;

    const segTag = document.createElement('span');
    segTag.className = 'seg-num';
    segTag.textContent = `#${word.segmentIndex + 1}`;

    chip.append(dot, label, segTag);

    chip.addEventListener('click', () => {
      const current = state.wordColors[word.index] || DEFAULT_PRIMARY;
      if (state.paintMode === 'toggle') {
        const accent = els.customColorPicker.value || DEFAULT_ACCENT;
        const nextColor = current.toLowerCase() === DEFAULT_PRIMARY.toLowerCase() ? accent : DEFAULT_PRIMARY;
        state.wordColors[word.index] = nextColor;
      } else {
        state.wordColors[word.index] = state.brushColor;
      }

      const tl = buildTimeline();
      const targetEntry = tl.entries[word.segmentIndex];
      if (targetEntry) {
        stopPlayback();
        state.currentTime = targetEntry.startTime + 0.05;
      }

      renderWordChips();
      renderCurrentPreview(true);
    });

    els.wordChips.appendChild(chip);
  });
}

// ---------- Clip List & Draggable Trim Window Slider ----------
function renderClipList() {
  const { segments } = parseCaptionSegments();
  els.clipCountBadge.textContent = `${state.clips.length} clip${state.clips.length === 1 ? '' : 's'}`;
  if (els.clearAllClipsBtn) {
    els.clearAllClipsBtn.disabled = state.clips.length === 0;
  }

  if (els.clipBatchBar) {
    els.clipBatchBar.classList.toggle('hidden', state.clips.length === 0);
  }
  if (els.fillCaptionsBtn) {
    const canFill = state.clips.length > 0 && segments.length > state.clips.length;
    els.fillCaptionsBtn.disabled = !canFill;
    els.fillCaptionsBtn.textContent = canFill ? `Fill to ${segments.length} Captions` : 'Matches Captions';
  }

  renderDiagnostics();

  if (!state.clips.length) {
    els.clipList.innerHTML =
      '<div class="empty-state">Tap <strong>Browse Files</strong> (recommended on Android — supports 60+ clips) or click <strong>Try Demo Clips</strong>.</div>';
    return;
  }

  els.clipList.innerHTML = '';

  state.clips.forEach((clip, idx) => {
    const { trimStart, trimDuration, maxStart } = getEffectiveTrim(clip);
    clip.trimStart = trimStart;

    const card = document.createElement('div');
    card.className = 'clip-card';
    if (clip.decodeWarning) card.classList.add('clip-warning');
    card.dataset.clipId = clip.id;

    const assignedTexts = [];
    if (segments.length) {
      if (state.loopClips) {
        segments.forEach((seg, sIdx) => {
          if (sIdx % state.clips.length === idx) {
            assignedTexts.push(seg.words.map((w) => w.display).join(' '));
          }
        });
      } else if (segments[idx]) {
        assignedTexts.push(segments[idx].words.map((w) => w.display).join(' '));
      }
    }
    const captionPreview = assignedTexts.length ? assignedTexts.join(' • ') : '(no caption)';

    const top = document.createElement('div');
    top.className = 'clip-top';

    const thumb = document.createElement('img');
    thumb.className = 'clip-thumb';
    thumb.src = clip.thumbUrl || '';
    thumb.alt = clip.name;
    thumb.style.cursor = 'pointer';
    thumb.title = 'Click to preview this clip';
    thumb.addEventListener('click', () => {
      stopPlayback();
      const tl = buildTimeline();
      const firstMatch = tl.entries.find((e) => e.clipIndex === idx);
      if (firstMatch) {
        state.currentTime = firstMatch.startTime;
        renderCurrentPreview(true);
      }
    });

    const meta = document.createElement('div');
    meta.className = 'clip-meta';

    const titleRow = document.createElement('div');
    titleRow.className = 'clip-title-row';

    const nameEl = document.createElement('span');
    nameEl.className = 'clip-name';
    nameEl.textContent = `${idx + 1}. ${clip.name}`;

    const actions = document.createElement('div');
    actions.className = 'clip-actions';

    const upBtn = document.createElement('button');
    upBtn.className = 'icon-btn';
    upBtn.title = 'Move up';
    upBtn.textContent = '↑';
    upBtn.disabled = idx === 0;
    upBtn.onclick = () => moveClip(idx, -1);

    const downBtn = document.createElement('button');
    downBtn.className = 'icon-btn';
    downBtn.title = 'Move down';
    downBtn.textContent = '↓';
    downBtn.disabled = idx === state.clips.length - 1;
    downBtn.onclick = () => moveClip(idx, 1);

    const dupBtn = document.createElement('button');
    dupBtn.className = 'icon-btn accent-btn';
    dupBtn.title = 'Duplicate clip (auto-shifts to next part of video)';
    dupBtn.textContent = '⧉';
    dupBtn.onclick = () => duplicateClip(idx, 1);

    const dup5Btn = document.createElement('button');
    dup5Btn.className = 'icon-btn wide-icon-btn';
    dup5Btn.title = 'Add 5 staggered copies of this clip (no re-import)';
    dup5Btn.textContent = '+5';
    dup5Btn.onclick = () => duplicateClip(idx, 5);

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn danger';
    delBtn.title = 'Remove clip';
    delBtn.textContent = '✕';
    delBtn.onclick = () => removeClip(idx);

    actions.append(upBtn, downBtn, dupBtn, dup5Btn, delBtn);
    titleRow.append(nameEl, actions);

    const tagRow = document.createElement('div');
    tagRow.className = 'clip-tags-row';

    const capTag = document.createElement('span');
    capTag.className = 'clip-caption-tag';
    capTag.textContent = captionPreview;
    tagRow.appendChild(capTag);

    if (clip.codec && clip.codec !== 'Unknown') {
      const codecTag = document.createElement('span');
      codecTag.className = 'clip-codec-tag';
      codecTag.textContent = clip.isHdrLike ? `${clip.codec} HDR` : clip.codec;
      tagRow.appendChild(codecTag);
    }

    if (clip.decodeWarning) {
      const warnTag = document.createElement('span');
      warnTag.className = 'clip-warn-tag';
      warnTag.title = clip.decodeWarning;
      warnTag.textContent = '⚠ Issue';
      warnTag.style.cursor = 'pointer';
      warnTag.addEventListener('click', () => showToast(`${clip.name}: ${clip.decodeWarning}`, 5500));
      tagRow.appendChild(warnTag);
    }

    meta.append(titleRow, tagRow);
    top.append(thumb, meta);

    const trimWrap = document.createElement('div');
    trimWrap.className = 'trim-window-wrap';

    const trimLabels = document.createElement('div');
    trimLabels.className = 'trim-labels';
    const rangeText = document.createElement('span');
    rangeText.textContent = `Window: ${trimStart.toFixed(2)}s – ${(trimStart + trimDuration).toFixed(2)}s`;
    const totalText = document.createElement('span');
    const resStr = clip.width && clip.height ? `${clip.width}×${clip.height} • ` : '';
    totalText.textContent = `${resStr}${clip.duration.toFixed(1)}s`;
    trimLabels.append(rangeText, totalText);

    const track = document.createElement('div');
    track.className = 'trim-track';

    const sel = document.createElement('div');
    sel.className = 'trim-selection';
    const leftPct = (trimStart / clip.duration) * 100;
    const widthPct = Math.min(100, (trimDuration / clip.duration) * 100);
    sel.style.left = `${leftPct}%`;
    sel.style.width = `${widthPct}%`;

    const grip = document.createElement('div');
    grip.className = 'trim-grip';
    sel.appendChild(grip);
    track.appendChild(sel);

    const updateWindowFromClientX = (clientX, grabOffsetPx) => {
      const rect = track.getBoundingClientRect();
      if (rect.width <= 0) return;
      const selWidthPx = (trimDuration / clip.duration) * rect.width;
      const desiredLeftPx = clientX - rect.left - grabOffsetPx;
      const clampedPx = Math.min(Math.max(0, desiredLeftPx), Math.max(0, rect.width - selWidthPx));
      const newStart = Math.min((clampedPx / rect.width) * clip.duration, maxStart);

      clip.trimStart = Number(newStart.toFixed(2));
      sel.style.left = `${(clip.trimStart / clip.duration) * 100}%`;
      rangeText.textContent = `Window: ${clip.trimStart.toFixed(2)}s – ${(clip.trimStart + trimDuration).toFixed(2)}s`;

      stopPlayback();
      const tl = buildTimeline();
      const firstMatch = tl.entries.find((e) => e.clipIndex === idx);
      if (firstMatch) {
        state.currentTime = firstMatch.startTime;
      }
      renderCurrentPreview(true);
    };

    track.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      track.setPointerCapture(e.pointerId);
      const selRect = sel.getBoundingClientRect();
      const clickedInsideSel = e.clientX >= selRect.left && e.clientX <= selRect.right;
      const grabOffset = clickedInsideSel ? e.clientX - selRect.left : selRect.width / 2;

      updateWindowFromClientX(e.clientX, grabOffset);

      const onMove = (moveEvt) => updateWindowFromClientX(moveEvt.clientX, grabOffset);
      const onUp = () => {
        track.removeEventListener('pointermove', onMove);
        track.removeEventListener('pointerup', onUp);
        track.removeEventListener('pointercancel', onUp);
      };

      track.addEventListener('pointermove', onMove);
      track.addEventListener('pointerup', onUp);
      track.addEventListener('pointercancel', onUp);
    });

    trimWrap.append(trimLabels, track);

    if (!state.globalTrimEnabled) {
      const customDurRow = document.createElement('div');
      customDurRow.className = 'clip-trim-duration';
      customDurRow.innerHTML = '<span>Clip length:</span>';
      const numInput = document.createElement('input');
      numInput.type = 'number';
      numInput.min = '0.2';
      numInput.max = clip.duration.toFixed(1);
      numInput.step = '0.1';
      numInput.value = trimDuration.toFixed(1);
      numInput.addEventListener('change', () => {
        const val = Math.min(clip.duration, Math.max(0.2, parseFloat(numInput.value) || 1.0));
        clip.trimDuration = val;
        clip.trimStart = Math.min(clip.trimStart, Math.max(0, clip.duration - val));
        renderClipList();
        renderCurrentPreview(true);
      });
      const unit = document.createElement('span');
      unit.textContent = 'sec';
      customDurRow.append(numInput, unit);
      trimWrap.appendChild(customDurRow);
    }

    card.append(top, trimWrap);
    els.clipList.appendChild(card);
  });
}

function moveClip(index, dir) {
  const target = index + dir;
  if (target < 0 || target >= state.clips.length) return;
  stopPlayback();
  const [item] = state.clips.splice(index, 1);
  state.clips.splice(target, 0, item);
  renderClipList();
  renderCurrentPreview(true);
}

function releaseClipResourcesIfUnused(clip) {
  if (!clip || clip.isDemo) return;
  if (clip.url) {
    const stillUsedUrl = state.clips.some((c) => c.url === clip.url);
    if (!stillUsedUrl) URL.revokeObjectURL(clip.url);
  }
  if (clip.cacheKey) {
    const stillUsedCache = state.clips.some((c) => c.cacheKey === clip.cacheKey);
    if (!stillUsedCache) removeOpfsFile(clip.cacheKey);
  }
}

function removeClip(index) {
  stopPlayback();
  const [removed] = state.clips.splice(index, 1);
  releaseClipResourcesIfUnused(removed);
  if (!state.clips.length) {
    releaseAllPreviewVideos();
    hasLastVideoFrame = false;
  }
  state.currentTime = 0;
  renderClipList();
  renderCurrentPreview(true);
}

function clearAllClips() {
  stopPlayback();
  releaseAllPreviewVideos();
  hasLastVideoFrame = false;
  const revoked = new Set();
  state.clips.forEach((c) => {
    if (!c.isDemo && c.url && !revoked.has(c.url)) {
      revoked.add(c.url);
      URL.revokeObjectURL(c.url);
    }
  });
  state.clips = [];
  state.currentTime = 0;
  clearOpfsCache();
  renderClipList();
  renderCurrentPreview(false);
  showToast('Cleared all clips and local cache.');
}

function removeFlaggedClips() {
  stopPlayback();
  const removedList = [];
  const kept = [];
  state.clips.forEach((c) => {
    if (c.decodeWarning) removedList.push(c);
    else kept.push(c);
  });
  state.clips = kept;
  // Safe ref-counted release so surviving duplicates of a shared clip keep working
  removedList.forEach((c) => releaseClipResourcesIfUnused(c));
  state.currentTime = 0;
  renderClipList();
  renderCurrentPreview(true);
  showToast(`Removed ${removedList.length} flagged clip${removedList.length === 1 ? '' : 's'}.`);
}

// ---------- Two-Pass Import Engine ----------
async function addVideoFiles(fileList) {
  if (isImporting) {
    showToast('Already importing clips — please wait a moment.');
    return;
  }

  const files = Array.from(fileList).filter(
    (f) => (f.type && f.type.startsWith('video/')) || VIDEO_EXT_RE.test(f.name || '')
  );
  if (!files.length) {
    showToast('No video files selected. Please pick MP4, MOV, or WebM files.');
    return;
  }

  isImporting = true;
  stopPlayback();
  releaseAllPreviewVideos();

  const useOpfs = isOpfsSupported() && (!els.opfsCacheToggle || els.opfsCacheToggle.checked);
  const stagedBatch = [];
  let addedCount = 0;
  let warningCount = 0;
  let failedCount = 0;
  let pickerReadErrors = 0;

  try {
    for (let i = 0; i < files.length; i++) {
      const origFile = files[i];
      const clipId = `clip_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
      const isPhotoPicker = looksLikeAndroidPhotoPickerFile(origFile);

      if (useOpfs || isPhotoPicker) {
        showToast(`Caching locally ${i + 1} / ${files.length}…`, 0);
        try {
          const staged = await stageFileToOpfs(origFile, clipId);
          stagedBatch.push({
            id: clipId,
            displayName: origFile.name,
            file: staged.file,
            cacheKey: staged.cacheKey,
            staged: staged.staged,
          });
        } catch (err) {
          failedCount += 1;
          const isNotReadable = /NotReadableError|changed|readable/i.test(`${err?.name} ${err?.message}`);
          if (isNotReadable) pickerReadErrors += 1;
          addDiagnostic(
            `FAILED reading "${origFile.name}" (${(origFile.size / 1048576).toFixed(1)}MB): ${err?.name || 'Error'} — ${err?.message || 'unreadable'}${
              isPhotoPicker ? ' [Android Photo Picker bug: use "Browse Files" instead of Gallery]' : ''
            }`
          );
        }
      } else {
        stagedBatch.push({
          id: clipId,
          displayName: origFile.name,
          file: origFile,
          cacheKey: null,
          staged: false,
        });
      }
    }

    for (let i = 0; i < stagedBatch.length; i++) {
      const item = stagedBatch[i];
      showToast(`Loading clip ${i + 1} / ${stagedBatch.length}…`, 0);

      const info = await inspectVideoFile(item.file);
      if (info.readError) {
        failedCount += 1;
        if (/NotReadableError/i.test(info.readError)) pickerReadErrors += 1;
        if (item.cacheKey) await removeOpfsFile(item.cacheKey);
        addDiagnostic(`FAILED reading "${item.displayName}" [${info.sizeMB}MB]: ${info.readError}`);
        continue;
      }

      const url = URL.createObjectURL(item.file);
      try {
        const meta = await probeVideoClip(url);
        if (meta.decodeWarning) {
          warningCount += 1;
          addDiagnostic(
            `Imported "${item.displayName}" [${info.codec}${info.isHdrLike ? ' HDR' : ''}, ${info.sizeMB}MB, ${meta.width}×${meta.height}] with warning: ${meta.decodeWarning}`
          );
        }

        state.clips.push({
          id: item.id,
          sourceKey: url,
          baseName: item.displayName,
          name: item.displayName,
          isDemo: false,
          file: item.file,
          cacheKey: item.cacheKey,
          url,
          codec: info.codec,
          isHdrLike: info.isHdrLike,
          sizeMB: info.sizeMB,
          duration: meta.duration,
          width: meta.width,
          height: meta.height,
          trimStart: 0,
          trimDuration: Math.min(state.globalTrimDuration, meta.duration),
          thumbUrl: meta.thumbUrl,
          decodeWarning: meta.decodeWarning,
        });
        addedCount += 1;
        renderClipList();
      } catch (err) {
        URL.revokeObjectURL(url);
        if (item.cacheKey) await removeOpfsFile(item.cacheKey);
        failedCount += 1;
        const codecNote = `${info.codec}${info.isHdrLike ? ' HDR' : ''}, ${info.sizeMB}MB, canPlay=${info.browserSupport}`;
        addDiagnostic(`FAILED decode "${item.displayName}" [${codecNote}]: ${err?.message || 'unsupported'}`);
      }
    }
  } finally {
    releaseProbeVideo();
    if (els.fileInput) els.fileInput.value = '';
    if (els.galleryInput) els.galleryInput.value = '';
    isImporting = false;
  }

  renderClipList();
  await renderCurrentPreview(true);

  if (pickerReadErrors > 0) {
    showToast(
      `Imported ${addedCount}/${files.length} — Android Photo Picker blocked ${pickerReadErrors} file(s). Use "Browse Files" instead of Gallery!`,
      7500
    );
  } else if (failedCount > 0 || warningCount > 0) {
    showToast(
      `Imported ${addedCount}/${files.length} clips (${failedCount} failed, ${warningCount} flagged — see Diagnostics).`,
      6500
    );
  } else {
    showToast(`Imported & cached all ${addedCount} clip${addedCount === 1 ? '' : 's'}!`);
  }
}

// ---------- Built-in Animated Demo Clips ----------
function makeDemoThumb(demoStyle) {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 128;
  const ctx = c.getContext('2d');
  drawDemoBackground(ctx, demoStyle, 1.2, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.8);
}

function loadDemoClips() {
  stopPlayback();
  const presets = [
    {
      name: 'Warm Sunset Glow',
      demoStyle: { c1: '#b57b5b', c2: '#8e5540', c3: '#4a2820', glow: 'rgba(255,214,186,0.38)', speed: 1.2, phase: 0.2, orbs: 5 },
    },
    {
      name: 'Rose Studio Light',
      demoStyle: { c1: '#9c5c6b', c2: '#6e3b4e', c3: '#2f1924', glow: 'rgba(255,180,225,0.34)', speed: 1.4, phase: 1.7, orbs: 6 },
    },
    {
      name: 'Golden Hour Blur',
      demoStyle: { c1: '#c48f5a', c2: '#94623c', c3: '#3f281a', glow: 'rgba(255,235,175,0.4)', speed: 1.1, phase: 3.1, orbs: 5 },
    },
    {
      name: 'Velvet Dusk',
      demoStyle: { c1: '#6c587b', c2: '#463759', c3: '#1d1629', glow: 'rgba(244,122,212,0.32)', speed: 1.3, phase: 4.5, orbs: 5 },
    },
  ];

  presets.forEach((p) => {
    state.clips.push({
      id: `demo_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      sourceKey: `demo:${p.name}`,
      baseName: p.name,
      name: p.name,
      isDemo: true,
      demoStyle: p.demoStyle,
      codec: 'Demo',
      duration: 4.0,
      trimStart: 0.5,
      trimDuration: state.globalTrimDuration,
      thumbUrl: makeDemoThumb(p.demoStyle),
      decodeWarning: '',
    });
  });

  state.currentTime = 0;
  renderClipList();
  renderCurrentPreview(false);
  showToast('Loaded 4 animated demo clips! Try Duplicate All or Fill to Captions.');
}

function syncFocusUiVisibility() {
  if (els.focusEmojiRow) {
    els.focusEmojiRow.style.display = state.focus.mode === 'emoji' ? 'flex' : 'none';
  }
}

// ---------- Event Listeners ----------
function bindEvents() {
  els.browseBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) addVideoFiles(e.target.files);
  });

  if (els.galleryBtn && els.galleryInput) {
    els.galleryBtn.addEventListener('click', () => els.galleryInput.click());
    els.galleryInput.addEventListener('change', (e) => {
      if (e.target.files?.length) addVideoFiles(e.target.files);
    });
  }

  if (els.clearAllClipsBtn) {
    els.clearAllClipsBtn.addEventListener('click', clearAllClips);
  }

  if (els.dupAllClipsBtn) {
    els.dupAllClipsBtn.addEventListener('click', duplicateAllClips);
  }
  if (els.fillCaptionsBtn) {
    els.fillCaptionsBtn.addEventListener('click', fillClipsToMatchCaptions);
  }
  if (els.spreadTrimsBtn) {
    els.spreadTrimsBtn.addEventListener('click', spreadDuplicateTrims);
  }
  if (els.shuffleClipsBtn) {
    els.shuffleClipsBtn.addEventListener('click', shuffleClipsNoAdjacent);
  }

  if (els.copyDiagBtn) {
    els.copyDiagBtn.addEventListener('click', async () => {
      const header = `Build: v9 (OPFS=${isOpfsSupported()})\nUA: ${navigator.userAgent}\nClips: ${state.clips.length}\n`;
      const text = header + diagnosticEntries.join('\n');
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied diagnostics report to clipboard!');
      } catch {
        showToast('Select & copy the diagnostics text manually.');
      }
    });
  }

  if (els.clearDiagBtn) {
    els.clearDiagBtn.addEventListener('click', () => {
      diagnosticEntries.length = 0;
      renderDiagnostics();
    });
  }

  if (els.removeFlaggedBtn) {
    els.removeFlaggedBtn.addEventListener('click', removeFlaggedClips);
  }

  els.dropZone.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.dropZone.classList.add('drag-over');
  });
  els.dropZone.addEventListener('dragleave', () => els.dropZone.classList.remove('drag-over'));
  els.dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    els.dropZone.classList.remove('drag-over');
    if (e.dataTransfer?.files?.length) addVideoFiles(e.dataTransfer.files);
  });

  els.loadDemoBtn.addEventListener('click', loadDemoClips);

  els.aspectRatio.addEventListener('change', () => {
    state.aspectRatio = els.aspectRatio.value;
    updateCanvasSize();
    renderCurrentPreview(false);
  });

  els.previewQuality.addEventListener('change', () => {
    state.previewQuality = Number(els.previewQuality.value) || 480;
    updateCanvasSize();
    renderCurrentPreview(false);
    showToast(`Editing preview set to ${state.previewQuality}p (export stays ${state.exportQuality}p).`);
  });

  const syncGlobalTrim = (val) => {
    const clamped = Math.min(10, Math.max(0.2, Number(val) || 1.0));
    state.globalTrimDuration = Number(clamped.toFixed(1));
    els.globalTrimNumber.value = state.globalTrimDuration.toFixed(1);
    els.globalTrimSlider.value = Math.min(5.0, state.globalTrimDuration).toFixed(1);
    renderClipList();
    renderCurrentPreview(false);
  };

  els.globalTrimSlider.addEventListener('input', (e) => syncGlobalTrim(e.target.value));
  els.globalTrimNumber.addEventListener('change', (e) => syncGlobalTrim(e.target.value));

  els.autoTrimEnabled.addEventListener('change', () => {
    state.globalTrimEnabled = els.autoTrimEnabled.checked;
    renderClipList();
    renderCurrentPreview(false);
  });

  els.loopClipsToggle.addEventListener('change', () => {
    state.loopClips = els.loopClipsToggle.checked;
    renderClipList();
    renderCurrentPreview(false);
  });

  els.applyAllTrimBtn.addEventListener('click', () => {
    state.clips.forEach((c) => {
      c.trimDuration = Math.min(state.globalTrimDuration, c.duration);
      c.trimStart = Math.min(c.trimStart, Math.max(0, c.duration - c.trimDuration));
    });
    renderClipList();
    renderCurrentPreview(true);
    showToast(`Applied ${state.globalTrimDuration.toFixed(1)}s trim to all clips.`);
  });

  els.playPauseBtn.addEventListener('click', () => {
    if (state.isPlaying) stopPlayback();
    else startPlayback();
  });

  els.timelineScrubber.addEventListener('input', () => {
    stopPlayback();
    state.currentTime = parseFloat(els.timelineScrubber.value) || 0;
    renderCurrentPreview(true);
  });

  els.exportFps.addEventListener('change', () => {
    state.exportFps = Number(els.exportFps.value);
  });
  els.exportQuality.addEventListener('change', () => {
    state.exportQuality = Number(els.exportQuality.value);
  });
  els.audioMode.addEventListener('change', () => {
    state.audioMode = els.audioMode.value;
  });

  els.captionInput.addEventListener('input', () => {
    state.captionText = els.captionInput.value;
    renderWordChips();
    renderClipList();
    renderCurrentPreview(false);
  });

  els.splitMode.addEventListener('change', () => {
    state.splitMode = els.splitMode.value;
    renderWordChips();
    renderClipList();
    renderCurrentPreview(false);
  });

  els.textCase.addEventListener('change', () => {
    state.textCase = els.textCase.value;
    renderWordChips();
    renderClipList();
    renderCurrentPreview(false);
  });

  els.allWhiteBtn.addEventListener('click', () => {
    state.wordColors = {};
    renderWordChips();
    renderCurrentPreview(false);
  });

  els.altPinkBtn.addEventListener('click', () => {
    const { words } = parseCaptionSegments();
    const accent = els.customColorPicker.value || DEFAULT_ACCENT;
    state.wordColors = {};
    words.forEach((w, i) => {
      state.wordColors[w.index] = i % 2 === 1 ? accent : DEFAULT_PRIMARY;
    });
    renderWordChips();
    renderCurrentPreview(false);
  });

  document.querySelectorAll('input[name="paintMode"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      state.paintMode = radio.value;
    });
  });

  els.colorSwatches.querySelectorAll('.swatch').forEach((btn) => {
    btn.addEventListener('click', () => {
      els.colorSwatches.querySelectorAll('.swatch').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const color = btn.dataset.color;
      state.brushColor = color;
      if (color.toLowerCase() !== DEFAULT_PRIMARY.toLowerCase()) {
        els.customColorPicker.value = color;
      }
      const brushRadio = document.querySelector('input[name="paintMode"][value="brush"]');
      if (brushRadio) {
        brushRadio.checked = true;
        state.paintMode = 'brush';
      }
    });
  });

  els.customColorPicker.addEventListener('input', (e) => {
    state.brushColor = e.target.value;
  });

  els.fontFamily.addEventListener('change', async () => {
    state.style.fontFamily = els.fontFamily.value;
    if (document.fonts) {
      await document.fonts.load(`400 64px "${state.style.fontFamily}"`).catch(() => {});
    }
    renderCurrentPreview(false);
  });

  els.fontWeight.addEventListener('change', () => {
    state.style.fontWeight = els.fontWeight.value;
    renderCurrentPreview(false);
  });

  els.fontSize.addEventListener('input', () => {
    state.style.fontSize = Number(els.fontSize.value);
    els.fontSizeVal.textContent = `${state.style.fontSize}px`;
    renderCurrentPreview(false);
  });

  els.posY.addEventListener('input', () => {
    state.style.posY = Number(els.posY.value);
    els.posYVal.textContent = `${state.style.posY}%`;
    renderCurrentPreview(false);
  });

  els.shadowStrength.addEventListener('input', () => {
    state.style.shadowStrength = Number(els.shadowStrength.value);
    els.shadowStrengthVal.textContent = `${state.style.shadowStrength}%`;
    renderCurrentPreview(false);
  });

  els.letterSpacing.addEventListener('input', () => {
    state.style.letterSpacing = Number(els.letterSpacing.value);
    els.letterSpacingVal.textContent = `${state.style.letterSpacing}px`;
    renderCurrentPreview(false);
  });

  els.popAnimToggle.addEventListener('change', () => {
    state.style.popAnim = els.popAnimToggle.checked;
    renderCurrentPreview(false);
  });

  els.dimBgToggle.addEventListener('change', () => {
    state.style.dimBg = els.dimBgToggle.checked;
    renderCurrentPreview(false);
  });

  if (els.focusEnabled) {
    els.focusEnabled.addEventListener('change', async () => {
      state.focus.enabled = els.focusEnabled.checked;
      if (state.focus.enabled && state.focus.mode === 'emoji') {
        await ensureFocusEmojiLoaded(state.focus.emoji).catch(() => null);
      }
      renderCurrentPreview(false);
    });
  }

  if (els.focusMode) {
    els.focusMode.addEventListener('change', async () => {
      state.focus.mode = els.focusMode.value;
      syncFocusUiVisibility();
      if (state.focus.enabled && state.focus.mode === 'emoji') {
        await ensureFocusEmojiLoaded(state.focus.emoji).catch(() => null);
      }
      renderCurrentPreview(false);
    });
  }

  const applyFocusEmoji = async (rawVal) => {
    const picked = extractPrimaryEmoji(rawVal);
    state.focus.emoji = picked;
    if (els.focusEmojiInput) els.focusEmojiInput.value = picked;
    if (els.emojiQuickBar) {
      els.emojiQuickBar.querySelectorAll('.emoji-pill').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.emoji === picked);
      });
    }
    await ensureFocusEmojiLoaded(picked).catch(() => null);
    renderCurrentPreview(false);
  };

  if (els.focusEmojiInput) {
    els.focusEmojiInput.addEventListener('input', () => {
      const val = els.focusEmojiInput.value.trim();
      if (val) applyFocusEmoji(val);
    });
  }

  if (els.emojiQuickBar) {
    els.emojiQuickBar.querySelectorAll('.emoji-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (els.focusEnabled && !state.focus.enabled) {
          state.focus.enabled = true;
          els.focusEnabled.checked = true;
        }
        if (els.focusMode && state.focus.mode !== 'emoji') {
          state.focus.mode = 'emoji';
          els.focusMode.value = 'emoji';
          syncFocusUiVisibility();
        }
        applyFocusEmoji(btn.dataset.emoji);
      });
    });
  }

  if (els.focusSize) {
    els.focusSize.addEventListener('input', () => {
      state.focus.size = Number(els.focusSize.value);
      els.focusSizeVal.textContent = `${state.focus.size}px`;
      renderCurrentPreview(false);
    });
  }

  if (els.focusCaptionGap) {
    els.focusCaptionGap.addEventListener('input', () => {
      state.focus.captionGap = Number(els.focusCaptionGap.value);
      els.focusCaptionGapVal.textContent = `${state.focus.captionGap}px`;
      renderCurrentPreview(false);
    });
  }

  if (els.focusPulse) {
    els.focusPulse.addEventListener('change', () => {
      state.focus.pulse = els.focusPulse.checked;
      renderCurrentPreview(false);
    });
  }

  if (els.focusGlow) {
    els.focusGlow.addEventListener('change', () => {
      state.focus.glow = els.focusGlow.checked;
      renderCurrentPreview(false);
    });
  }

  if (els.focusGlowColor) {
    els.focusGlowColor.addEventListener('input', () => {
      state.focus.glowColor = els.focusGlowColor.value;
      renderCurrentPreview(false);
    });
  }

  els.overlayType.addEventListener('change', () => {
    state.overlay.type = els.overlayType.value;
    renderCurrentPreview(false);
  });

  els.overlayBlend.addEventListener('change', () => {
    state.overlay.blendMode = els.overlayBlend.value;
    renderCurrentPreview(false);
  });

  els.overlayOpacity.addEventListener('input', () => {
    state.overlay.opacity = Number(els.overlayOpacity.value);
    els.overlayOpacityVal.textContent = `${state.overlay.opacity}%`;
    renderCurrentPreview(false);
  });

  els.overlaySpeed.addEventListener('input', () => {
    state.overlay.speed = Number(els.overlaySpeed.value);
    els.overlaySpeedVal.textContent = `${state.overlay.speed.toFixed(1)}x`;
    renderCurrentPreview(false);
  });

  els.overlayDensity.addEventListener('input', () => {
    state.overlay.density = Number(els.overlayDensity.value);
    els.overlayDensityVal.textContent = `${state.overlay.density}`;
    renderCurrentPreview(false);
  });

  els.overlayColor.addEventListener('input', () => {
    state.overlay.color = els.overlayColor.value;
    renderCurrentPreview(false);
  });

  els.overlayReverse.addEventListener('change', () => {
    state.overlay.reverse = els.overlayReverse.checked;
    renderCurrentPreview(false);
  });

  els.musicPreset.addEventListener('change', () => {
    state.music.preset = els.musicPreset.value;
    if (state.music.preset === 'custom' && !hasCustomAudioBuffer()) {
      els.customAudioInput.click();
    }
    if (isAuditioningMusic || state.isPlaying) {
      if (state.music.preset === 'none') {
        stopLiveAmbient();
        if (isAuditioningMusic) stopAuditionMusic();
      } else {
        startLiveAmbient(state.music, 60);
      }
    }
  });

  els.musicVolume.addEventListener('input', () => {
    state.music.volume = Number(els.musicVolume.value);
    els.musicVolumeVal.textContent = `${state.music.volume}%`;
    updateLiveAmbientVolume(state.music.volume);
  });

  els.musicFadeToggle.addEventListener('change', () => {
    state.music.fadeEdges = els.musicFadeToggle.checked;
  });

  els.customAudioBtn.addEventListener('click', () => els.customAudioInput.click());
  els.customAudioInput.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const info = await loadCustomAudioFile(file);
      state.music.customName = info.name;
      state.music.preset = 'custom';
      els.musicPreset.value = 'custom';
      els.customAudioLabel.textContent = `${info.name} (${info.duration.toFixed(1)}s)`;
      showToast(`Loaded ambient audio: ${info.name}`);
    } catch {
      showToast('Could not decode audio file. Try MP3, WAV, or M4A.');
    }
    els.customAudioInput.value = '';
  });

  els.auditionMusicBtn.addEventListener('click', () => {
    if (isAuditioningMusic) {
      stopAuditionMusic();
      return;
    }
    if (state.music.preset === 'none') {
      showToast('Choose a meditative preset or upload an audio file first.');
      return;
    }
    if (state.music.preset === 'custom' && !hasCustomAudioBuffer()) {
      showToast('Upload a custom audio file first.');
      return;
    }
    stopPlayback();
    isAuditioningMusic = true;
    els.auditionMusicBtn.textContent = 'Stop Audio';
    startLiveAmbient(state.music, 30);
  });

  els.exportBtn.addEventListener('click', async () => {
    stopPlayback();
    exportAbortController = new AbortController();

    els.exportOverlay.classList.remove('hidden');
    els.exportBtn.disabled = true;
    els.exportProgressBar.style.width = '0%';
    els.exportPercentText.textContent = '0%';
    els.exportStatusTitle.textContent = 'Rendering Video…';
    els.exportStatusDetail.textContent = 'Preparing frames locally in your browser';

    try {
      const result = await exportVideo({
        signal: exportAbortController.signal,
        onDiagnostic: (msg) => addDiagnostic(msg),
        onProgress: (ratio, message) => {
          const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
          els.exportProgressBar.style.width = `${pct}%`;
          els.exportPercentText.textContent = `${pct}%`;
          if (message) els.exportStatusDetail.textContent = message;
        },
      });
      showToast(`Exported ${result.format}!`, 6000);
    } catch (err) {
      if (err.message === 'Export cancelled') {
        showToast('Export cancelled.');
      } else {
        addDiagnostic(`Export aborted: ${err?.message || 'unknown error'}`);
        showToast(err.message || 'Export failed.', 6000);
      }
    } finally {
      els.exportOverlay.classList.add('hidden');
      els.exportBtn.disabled = false;
      exportAbortController = null;
      renderCurrentPreview(true);
    }
  });

  els.cancelExportBtn.addEventListener('click', () => {
    if (exportAbortController) exportAbortController.abort();
  });
}

async function init() {
  clearOpfsCache();
  updateCanvasSize();
  bindEvents();
  syncFocusUiVisibility();
  renderWordChips();
  renderClipList();

  ensureFocusEmojiLoaded(state.focus.emoji).catch(() => null);

  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  renderCurrentPreview(false);
}

init();
