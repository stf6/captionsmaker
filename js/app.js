import {
  state,
  DEFAULT_PRIMARY,
  DEFAULT_ACCENT,
  getCanvasDimensions,
  parseCaptionSegments,
  getEffectiveTrim,
  buildTimeline,
  findTimelineEntryAt,
} from './state.js';
import { renderFrame, drawDemoBackground } from './renderer.js';
import { exportVideo, seekVideoElement } from './exporter.js';
import {
  loadCustomAudioFile,
  hasCustomAudioBuffer,
  startLiveAmbient,
  stopLiveAmbient,
  updateLiveAmbientVolume,
} from './audio.js';

const els = {
  aspectRatio: document.getElementById('aspectRatio'),
  previewQuality: document.getElementById('previewQuality'),
  loadDemoBtn: document.getElementById('loadDemoBtn'),
  exportBtn: document.getElementById('exportBtn'),

  dropZone: document.getElementById('dropZone'),
  fileInput: document.getElementById('fileInput'),
  browseBtn: document.getElementById('browseBtn'),
  clipCountBadge: document.getElementById('clipCountBadge'),
  clipList: document.getElementById('clipList'),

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

  // Hypno Overlay controls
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

  // Meditative Ambient Music controls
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
let rafId = null;
let lastFramePerf = 0;
let playingEntryIndex = -1;
let playingVideoEl = null;
let toastTimer = null;
let exportAbortController = null;
let isAuditioningMusic = false;

function showToast(msg) {
  els.toast.textContent = msg;
  els.toast.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.add('hidden'), 3400);
}

function updateCanvasSize() {
  const { width, height } = getCanvasDimensions(state.aspectRatio, state.previewQuality);
  els.previewCanvas.width = width;
  els.previewCanvas.height = height;
  if (els.previewResBadge) {
    els.previewResBadge.textContent = `Edit: ${width}×${height}`;
  }
}

function stopAuditionMusic() {
  if (isAuditioningMusic) {
    isAuditioningMusic = false;
    stopLiveAmbient();
    if (els.auditionMusicBtn) els.auditionMusicBtn.textContent = 'Test Audio';
  }
}

function stopPlayback() {
  state.isPlaying = false;
  els.playPauseBtn.textContent = 'Play';
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (playingVideoEl) {
    playingVideoEl.pause();
    playingVideoEl.muted = true;
    playingVideoEl = null;
  }
  playingEntryIndex = -1;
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

async function renderCurrentPreview(shouldSeekVideo = true) {
  const timeline = buildTimeline();
  updateTimelineReadout(timeline);

  if (!timeline.entries.length) {
    renderFrame(previewCtx, els.previewCanvas.width, els.previewCanvas.height, null, state.currentTime);
    highlightActiveClipCard(null);
    return;
  }

  const active = findTimelineEntryAt(timeline, state.currentTime);
  if (active) {
    if (shouldSeekVideo && !active.entry.clip.isDemo && active.entry.clip.videoEl) {
      await seekVideoElement(active.entry.clip.videoEl, active.entry.clipStart + active.localTime);
    }
    renderFrame(previewCtx, els.previewCanvas.width, els.previewCanvas.height, active, state.currentTime);
    highlightActiveClipCard(active.entry.clip.id);
  }
}

function highlightActiveClipCard(clipId) {
  const cards = els.clipList.querySelectorAll('.clip-card');
  cards.forEach((card) => {
    card.classList.toggle('active-clip', card.dataset.clipId === clipId);
  });
}

function preCueNextClip(timeline, currentEntryIdx, currentVideoEl) {
  const nextIdx = (currentEntryIdx + 1) % timeline.entries.length;
  const nextEntry = timeline.entries[nextIdx];
  if (
    nextEntry &&
    !nextEntry.clip.isDemo &&
    nextEntry.clip.videoEl &&
    nextEntry.clip.videoEl !== currentVideoEl
  ) {
    const nv = nextEntry.clip.videoEl;
    nv.pause();
    if (Math.abs(nv.currentTime - nextEntry.clipStart) > 0.04) {
      try {
        nv.currentTime = nextEntry.clipStart;
      } catch {
        // ignore
      }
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

  if (state.currentTime >= timeline.totalDuration - 0.04) {
    state.currentTime = 0;
  }

  // Pre-cue initial clip before clock starts so opening frame has zero hitch
  const initialActive = findTimelineEntryAt(timeline, state.currentTime);
  if (initialActive && !initialActive.entry.clip.isDemo && initialActive.entry.clip.videoEl) {
    await seekVideoElement(
      initialActive.entry.clip.videoEl,
      initialActive.entry.clipStart + initialActive.localTime
    );
  }

  state.isPlaying = true;
  els.playPauseBtn.textContent = 'Pause';
  lastFramePerf = performance.now();
  playingEntryIndex = -1;

  // Start meditative ambient soundtrack synced with playback
  if (state.music.preset !== 'none') {
    const remaining = Math.max(2, timeline.totalDuration - state.currentTime);
    startLiveAmbient(state.music, remaining + 2);
  }

  const step = (now) => {
    if (!state.isPlaying) return;
    const rawDt = Math.min(0.08, (now - lastFramePerf) / 1000);
    lastFramePerf = now;

    const tl = buildTimeline();
    if (!tl.entries.length) {
      stopPlayback();
      return;
    }

    // Hold timeline progression briefly if active video element is mid-seek so clips never stutter/drop opening frames
    const waitingForSeek = Boolean(playingVideoEl && (playingVideoEl.seeking || playingVideoEl.readyState < 2));
    if (!waitingForSeek) {
      state.currentTime += rawDt;
    }

    if (state.currentTime >= tl.totalDuration) {
      state.currentTime = 0;
      playingEntryIndex = -1;
      if (state.music.preset !== 'none') {
        startLiveAmbient(state.music, tl.totalDuration + 2);
      }
    }

    const active = findTimelineEntryAt(tl, state.currentTime);
    if (active) {
      if (active.entry.entryIndex !== playingEntryIndex) {
        if (playingVideoEl) {
          playingVideoEl.pause();
          playingVideoEl.muted = true;
        }
        playingEntryIndex = active.entry.entryIndex;
        const clip = active.entry.clip;
        if (!clip.isDemo && clip.videoEl) {
          playingVideoEl = clip.videoEl;
          playingVideoEl.muted = state.audioMode === 'mute';
          const desired = active.entry.clipStart + active.localTime;
          if (Math.abs(playingVideoEl.currentTime - desired) > 0.05) {
            playingVideoEl.currentTime = desired;
          }
          playingVideoEl.play().catch(() => {});
        } else {
          playingVideoEl = null;
        }

        // Pre-cue the upcoming clip while this one plays
        preCueNextClip(tl, playingEntryIndex, playingVideoEl);
        highlightActiveClipCard(clip.id);
      }

      if (!playingVideoEl || (!playingVideoEl.seeking && playingVideoEl.readyState >= 2)) {
        renderFrame(previewCtx, els.previewCanvas.width, els.previewCanvas.height, active, state.currentTime);
      }
      updateTimelineReadout(tl);
    }

    rafId = requestAnimationFrame(step);
  };

  rafId = requestAnimationFrame(step);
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

  if (!state.clips.length) {
    els.clipList.innerHTML =
      '<div class="empty-state">Upload clips above or click <strong>Try Demo Clips</strong> to test the trim window slider and word-by-word captions.</div>';
    return;
  }

  els.clipList.innerHTML = '';

  state.clips.forEach((clip, idx) => {
    const { trimStart, trimDuration, maxStart } = getEffectiveTrim(clip);
    clip.trimStart = trimStart;

    const card = document.createElement('div');
    card.className = 'clip-card';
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
    dupBtn.className = 'icon-btn';
    dupBtn.title = 'Duplicate clip';
    dupBtn.textContent = '⧉';
    dupBtn.onclick = () => duplicateClip(idx);

    const delBtn = document.createElement('button');
    delBtn.className = 'icon-btn danger';
    delBtn.title = 'Remove clip';
    delBtn.textContent = '✕';
    delBtn.onclick = () => removeClip(idx);

    actions.append(upBtn, downBtn, dupBtn, delBtn);
    titleRow.append(nameEl, actions);

    const capTag = document.createElement('span');
    capTag.className = 'clip-caption-tag';
    capTag.textContent = captionPreview;

    meta.append(titleRow, capTag);
    top.append(thumb, meta);

    const trimWrap = document.createElement('div');
    trimWrap.className = 'trim-window-wrap';

    const trimLabels = document.createElement('div');
    trimLabels.className = 'trim-labels';
    const rangeText = document.createElement('span');
    rangeText.textContent = `Window: ${trimStart.toFixed(2)}s – ${(trimStart + trimDuration).toFixed(2)}s`;
    const totalText = document.createElement('span');
    totalText.textContent = `Clip: ${clip.duration.toFixed(1)}s`;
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

async function duplicateClip(index) {
  const orig = state.clips[index];
  if (!orig) return;
  stopPlayback();

  if (orig.isDemo) {
    state.clips.splice(index + 1, 0, {
      ...orig,
      id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${orig.name} (copy)`,
    });
  } else {
    const videoEl = document.createElement('video');
    videoEl.src = orig.url;
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';
    await new Promise((r) => {
      videoEl.addEventListener('loadedmetadata', r, { once: true });
      videoEl.load();
    });
    state.clips.splice(index + 1, 0, {
      ...orig,
      id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: `${orig.name} (copy)`,
      videoEl,
    });
  }

  renderClipList();
  renderCurrentPreview(true);
}

function removeClip(index) {
  stopPlayback();
  const [removed] = state.clips.splice(index, 1);
  if (removed && removed.videoEl) {
    removed.videoEl.pause();
  }
  state.currentTime = 0;
  renderClipList();
  renderCurrentPreview(true);
}

// ---------- File Ingestion ----------
function captureVideoThumb(videoEl) {
  const c = document.createElement('canvas');
  c.width = 96;
  c.height = 128;
  const ctx = c.getContext('2d');
  const vw = videoEl.videoWidth || 96;
  const vh = videoEl.videoHeight || 128;
  const targetRatio = c.width / c.height;
  const ratio = vw / vh;
  let sx = 0,
    sy = 0,
    sw = vw,
    sh = vh;
  if (ratio > targetRatio) {
    sw = vh * targetRatio;
    sx = (vw - sw) / 2;
  } else {
    sh = vw / targetRatio;
    sy = (vh - sh) / 2;
  }
  ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.7);
}

async function addVideoFiles(fileList) {
  const files = Array.from(fileList).filter((f) => f.type.startsWith('video/'));
  if (!files.length) {
    showToast('Please select video files (MP4, MOV, WebM).');
    return;
  }

  stopPlayback();

  for (const file of files) {
    const url = URL.createObjectURL(file);
    const videoEl = document.createElement('video');
    videoEl.src = url;
    videoEl.muted = true;
    videoEl.playsInline = true;
    videoEl.preload = 'auto';

    try {
      await new Promise((resolve, reject) => {
        videoEl.addEventListener('loadedmetadata', resolve, { once: true });
        videoEl.addEventListener('error', reject, { once: true });
        videoEl.load();
      });

      const duration = Math.max(0.2, videoEl.duration || 1);
      await seekVideoElement(videoEl, Math.min(0.2, duration / 2), { forceWait: true });
      const thumbUrl = captureVideoThumb(videoEl);

      state.clips.push({
        id: `clip_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        name: file.name,
        isDemo: false,
        url,
        videoEl,
        duration,
        trimStart: 0,
        trimDuration: Math.min(state.globalTrimDuration, duration),
        thumbUrl,
      });
    } catch {
      URL.revokeObjectURL(url);
      showToast(`Could not load ${file.name}`);
    }
  }

  renderClipList();
  renderCurrentPreview(true);
  showToast(`Added ${files.length} clip${files.length === 1 ? '' : 's'}.`);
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
      name: p.name,
      isDemo: true,
      demoStyle: p.demoStyle,
      duration: 4.0,
      trimStart: 0.5,
      trimDuration: state.globalTrimDuration,
      thumbUrl: makeDemoThumb(p.demoStyle),
    });
  });

  state.currentTime = 0;
  renderClipList();
  renderCurrentPreview(false);
  showToast('Loaded 4 animated demo clips! Try a Hypno Overlay or Meditative Audio too.');
}

// ---------- Event Listeners ----------
function bindEvents() {
  els.browseBtn.addEventListener('click', () => els.fileInput.click());
  els.fileInput.addEventListener('change', (e) => {
    if (e.target.files?.length) addVideoFiles(e.target.files);
    els.fileInput.value = '';
  });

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

  // Aspect ratio & low-res preview selector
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

  // Global Auto-Trim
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

  // Transport controls
  els.playPauseBtn.addEventListener('click', () => {
    if (state.isPlaying) stopPlayback();
    else startPlayback();
  });

  els.timelineScrubber.addEventListener('input', () => {
    stopPlayback();
    state.currentTime = parseFloat(els.timelineScrubber.value) || 0;
    renderCurrentPreview(true);
  });

  // Export options
  els.exportFps.addEventListener('change', () => {
    state.exportFps = Number(els.exportFps.value);
  });
  els.exportQuality.addEventListener('change', () => {
    state.exportQuality = Number(els.exportQuality.value);
  });
  els.audioMode.addEventListener('change', () => {
    state.audioMode = els.audioMode.value;
  });

  // Caption text & splitting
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

  // Word color buttons & swatches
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

  // Typography controls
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

  // ---------- Hypno Overlay Controls ----------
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

  // ---------- Meditative Ambient Music Controls ----------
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

  // Export workflow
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
        onProgress: (ratio, message) => {
          const pct = Math.round(Math.min(1, Math.max(0, ratio)) * 100);
          els.exportProgressBar.style.width = `${pct}%`;
          els.exportPercentText.textContent = `${pct}%`;
          if (message) els.exportStatusDetail.textContent = message;
        },
      });
      showToast(`Exported ${result.format} successfully!`);
    } catch (err) {
      if (err.message === 'Export cancelled') {
        showToast('Export cancelled.');
      } else {
        showToast(err.message || 'Export failed.');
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

// ---------- Init ----------
async function init() {
  updateCanvasSize();
  bindEvents();
  renderWordChips();
  renderClipList();

  if (document.fonts && document.fonts.ready) {
    await document.fonts.ready;
  }
  renderCurrentPreview(false);
}

init();
