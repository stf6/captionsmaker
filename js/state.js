export const DEFAULT_PRIMARY = '#FFFFFF';
export const DEFAULT_ACCENT = '#F47AD4';

export const state = {
  clips: [],
  globalTrimEnabled: true,
  globalTrimDuration: 1.0,
  loopClips: true,

  captionText: 'Stop scrolling if you want clean aesthetic captions for your videos',
  splitMode: '1',
  textCase: 'as-is',
  // Map of wordIndex -> hex color string
  wordColors: {
    3: DEFAULT_ACCENT, // "you"
    6: DEFAULT_ACCENT, // "aesthetic"
    9: DEFAULT_ACCENT, // "your"
  },

  paintMode: 'toggle', // 'toggle' | 'brush'
  brushColor: DEFAULT_ACCENT,

  aspectRatio: '9:16',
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

  currentTime: 0,
  isPlaying: false,
  selectedClipId: null,
};

export function getCanvasDimensions(aspectRatio = state.aspectRatio, quality = state.exportQuality) {
  const q = Number(quality) || 1080;
  let w = 1080;
  let h = 1920;

  if (aspectRatio === '9:16') {
    w = q === 720 ? 720 : 1080;
    h = q === 720 ? 1280 : 1920;
  } else if (aspectRatio === '1:1') {
    w = q === 720 ? 720 : 1080;
    h = w;
  } else {
    // 16:9
    w = q === 720 ? 1280 : 1920;
    h = q === 720 ? 720 : 1080;
  }

  // Ensure even dimensions for H.264 WebCodecs encoding
  return {
    width: w % 2 === 0 ? w : w - 1,
    height: h % 2 === 0 ? h : h - 1,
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
      };
    }
  }
  const last = timeline.entries[timeline.entries.length - 1];
  return {
    entry: last,
    localTime: Math.max(0, last.duration - 0.001),
  };
}
