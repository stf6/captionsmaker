export const DEFAULT_PRIMARY = '#FFFFFF';
export const DEFAULT_ACCENT = '#F47AD4';

export const ASPECT_RATIOS = {
  '9:16': [9, 16],
  '4:5': [4, 5],
  '3:4': [3, 4],
  '1:1': [1, 1],
  '4:3': [4, 3],
  '16:9': [16, 9],
  '21:9': [21, 9],
};

export const state = {
  clips: [],
  globalTrimEnabled: true,
  globalTrimDuration: 1.0,
  loopClips: true,

  captionText: 'Stop scrolling if you want clean aesthetic captions for your videos',
  splitMode: '1',
  textCase: 'as-is',
  wordColors: {
    3: DEFAULT_ACCENT,
    6: DEFAULT_ACCENT,
    9: DEFAULT_ACCENT,
  },

  paintMode: 'toggle',
  brushColor: DEFAULT_ACCENT,

  aspectRatio: '9:16',
  previewQuality: 480,
  exportFps: 30,
  exportQuality: 1080,
  audioMode: 'mute',

  style: {
    fontFamily: 'Libre Baskerville',
    fontWeight: '400',
    fontSize: 128,
    posY: 50,
    shadowStrength: 35,
    letterSpacing: -1,
    popAnim: false,
    dimBg: false,
  },

  focus: {
    enabled: false, // Off by default; toggle on to lock center focus + run captions below
    mode: 'emoji', // 'emoji' | 'dot' | 'ring'
    emoji: '🌀',
    size: 132,
    captionGap: 52, // Spacing below center focus point before captions begin
    pulse: true,
    glow: true,
    glowColor: DEFAULT_ACCENT,
  },

  overlay: {
    type: 'none',
    opacity: 32,
    speed: 1.0,
    density: 6,
    color: DEFAULT_ACCENT,
    blendMode: 'screen',
    reverse: false,
  },

  music: {
    preset: 'none',
    volume: 45,
    fadeEdges: true,
    customName: '',
    customOffset: 0,
  },

  currentTime: 0,
  isPlaying: false,
  selectedClipId: null,
};

function makeEven(n) {
  const rounded = Math.max(16, Math.round(n));
  return rounded % 2 === 0 ? rounded : rounded - 1;
}

export function getCanvasDimensions(aspectRatio = state.aspectRatio, quality = state.exportQuality) {
  const [rw, rh] = ASPECT_RATIOS[aspectRatio] || [9, 16];
  const shortSide = Number(quality) || 1080;

  let width;
  let height;
  if (rw <= rh) {
    width = shortSide;
    height = (shortSide * rh) / rw;
  } else {
    height = shortSide;
    width = (shortSide * rw) / rh;
  }

  return {
    width: makeEven(width),
    height: makeEven(height),
  };
}

export function formatWordCase(word, textCase = state.textCase) {
  if (textCase === 'lower') return word.toLowerCase();
  if (textCase === 'upper') return word.toUpperCase();
  return word;
}

export function parseCaptionSegments(
  text = state.captionText,
  splitMode = state.splitMode,
  textCase = state.textCase,
  wordColors = state.wordColors
) {
  const words = [];
  const segments = [];
  const trimmed = (text || '').trim();
  if (!trimmed) return { words, segments };

  let wordIdx = 0;

  if (splitMode === 'lines') {
    const lines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    lines.forEach((line, segIndex) => {
      const tokens = line.split(/\s+/).filter(Boolean);
      const segWords = tokens.map((raw) => {
        const entry = {
          index: wordIdx,
          text: raw,
          display: formatWordCase(raw, textCase),
          color: wordColors[wordIdx] || DEFAULT_PRIMARY,
          segmentIndex: segIndex,
        };
        words.push(entry);
        wordIdx += 1;
        return entry;
      });
      segments.push({ index: segIndex, words: segWords });
    });
  } else {
    const perClip = Math.max(1, parseInt(splitMode, 10) || 1);
    const tokens = trimmed.split(/\s+/).filter(Boolean);

    for (let i = 0; i < tokens.length; i += perClip) {
      const segIndex = segments.length;
      const chunk = tokens.slice(i, i + perClip);
      const segWords = chunk.map((raw) => {
        const entry = {
          index: wordIdx,
          text: raw,
          display: formatWordCase(raw, textCase),
          color: wordColors[wordIdx] || DEFAULT_PRIMARY,
          segmentIndex: segIndex,
        };
        words.push(entry);
        wordIdx += 1;
        return entry;
      });
      segments.push({ index: segIndex, words: segWords });
    }
  }

  return { words, segments };
}

export function getEffectiveTrim(clip) {
  const maxDur = Math.max(0.2, clip.duration || 0.2);
  const rawDur = state.globalTrimEnabled ? state.globalTrimDuration : clip.trimDuration;
  const trimDuration = Math.min(Math.max(0.2, rawDur), maxDur);
  const maxStart = Math.max(0, maxDur - trimDuration);
  const trimStart = Math.min(Math.max(0, clip.trimStart || 0), maxStart);
  return { trimStart, trimDuration, maxStart };
}

export function buildTimeline() {
  const { segments } = parseCaptionSegments();
  if (state.clips.length === 0) {
    return { entries: [], totalDuration: 0, segments };
  }

  const totalEntries =
    segments.length === 0
      ? state.clips.length
      : state.loopClips
      ? Math.max(state.clips.length, segments.length)
      : state.clips.length;

  const entries = [];
  let cursor = 0;

  for (let i = 0; i < totalEntries; i++) {
    const clipIndex = i % state.clips.length;
    const clip = state.clips[clipIndex];
    const { trimStart, trimDuration } = getEffectiveTrim(clip);
    const seg = segments[i] || null;

    entries.push({
      entryIndex: i,
      clipIndex,
      clip,
      clipStart: trimStart,
      duration: trimDuration,
      startTime: cursor,
      endTime: cursor + trimDuration,
      words: seg ? seg.words : [],
    });

    cursor += trimDuration;
  }

  return { entries, totalDuration: cursor, segments };
}

export function findTimelineEntryAt(timeline, time) {
  if (!timeline.entries.length) return null;
  const clamped = Math.min(Math.max(0, time), Math.max(0, timeline.totalDuration - 0.0001));
  for (let i = 0; i < timeline.entries.length; i++) {
    const entry = timeline.entries[i];
    if (clamped >= entry.startTime && clamped < entry.endTime) {
      return {
        entry,
        localTime: clamped - entry.startTime,
        globalTime: clamped,
      };
    }
  }
  const last = timeline.entries[timeline.entries.length - 1];
  return {
    entry: last,
    localTime: Math.max(0, last.duration - 0.001),
    globalTime: Math.max(0, timeline.totalDuration - 0.001),
  };
}
