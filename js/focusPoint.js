// Center Point Focus Renderer with High-Res iOS-Style Apple Emoji Support
// Loads crisp 160x160 Apple emoji PNGs (CORS-safe for HTML5 Canvas & MP4 export),
// with automatic fallback to jsDelivr 64px Apple PNGs and native emoji text if offline.

const emojiCache = new Map();
const emojiPromises = new Map();

function hexToRgb(hex) {
  const clean = (hex || '#F47AD4').replace('#', '');
  const full = clean.length === 3 ? clean.split('').map((c) => c + c).join('') : clean;
  const num = parseInt(full, 16);
  if (Number.isNaN(num)) return { r: 244, g: 122, b: 212 };
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function rgba(rgb, alpha) {
  return `rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`;
}

// Extract the first grapheme cluster (so pasting multiple characters still focuses on 1 emoji)
export function extractPrimaryEmoji(input) {
  const raw = (input || '').trim();
  if (!raw) return '🌀';
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const seg = new Intl.Segmenter('en', { granularity: 'grapheme' });
    for (const part of seg.segment(raw)) {
      if (part.segment.trim()) return part.segment;
    }
  }
  return Array.from(raw)[0] || '🌀';
}

function emojiToHexCandidates(emoji) {
  const cps = Array.from(emoji).map((ch) => ch.codePointAt(0).toString(16).toLowerCase());
  const full = cps.join('-');
  const noFe0f = cps.filter((c) => c !== 'fe0f').join('-');
  const withFe0f = cps.length === 1 && cps[0] !== 'fe0f' ? `${cps[0]}-fe0f` : '';

  const set = new Set();
  if (full) set.add(full);
  if (noFe0f) set.add(noFe0f);
  if (withFe0f) set.add(withFe0f);
  return Array.from(set);
}

function loadCorsImage(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.decoding = 'async';
    img.onload = () => {
      if (img.naturalWidth > 0 && img.naturalHeight > 0) resolve(img);
      else reject(new Error('Empty image'));
    };
    img.onerror = () => reject(new Error('Image load failed'));
    img.src = url;
  });
}

export async function ensureFocusEmojiLoaded(emojiRaw, onReady = null) {
  const emoji = extractPrimaryEmoji(emojiRaw);
  if (emojiCache.has(emoji)) {
    return emojiCache.get(emoji);
  }
  if (emojiPromises.has(emoji)) {
    return emojiPromises.get(emoji);
  }

  const candidates = emojiToHexCandidates(emoji);
  const urls = [];
  // Prefer crisp 160x160 Apple iOS PNGs first, then 64x64 jsDelivr Apple PNGs
  for (const hex of candidates) {
    urls.push(`https://raw.githubusercontent.com/iamcal/emoji-data/master/img-apple-160/${hex}.png`);
  }
  for (const hex of candidates) {
    urls.push(`https://cdn.jsdelivr.net/npm/emoji-datasource-apple/img/apple/64/${hex}.png`);
  }

  const p = (async () => {
    for (const url of urls) {
      try {
        const img = await loadCorsImage(url);
        emojiCache.set(emoji, img);
        if (onReady) onReady(img);
        return img;
      } catch {
        // try next URL variant
      }
    }
    emojiCache.set(emoji, null);
    return null;
  })();

  emojiPromises.set(emoji, p);
  return p;
}

export function getFocusVisualHeight(focusConfig, width, height) {
  if (!focusConfig || !focusConfig.enabled) return 0;
  const scaleFactor = Math.min(width, height) / 1080;
  return Math.max(20, Math.round((focusConfig.size || 120) * scaleFactor));
}

export function drawCenterFocusPoint(ctx, width, height, globalTime, focusConfig, onEmojiLoaded = null) {
  if (!focusConfig || !focusConfig.enabled) return;

  const scaleFactor = Math.min(width, height) / 1080;
  const baseSize = Math.max(20, Math.round((focusConfig.size || 120) * scaleFactor));
  const cx = width / 2;
  const cy = height / 2;

  const pulseScale = focusConfig.pulse ? 1 + 0.065 * Math.sin(globalTime * 2.4) : 1;
  const size = baseSize * pulseScale;
  const rgb = hexToRgb(focusConfig.glowColor || '#F47AD4');

  ctx.save();
  ctx.translate(cx, cy);

  // Optional soft hypnotic glow halo behind the focus point
  if (focusConfig.glow) {
    const haloR = size * 0.92;
    const halo = ctx.createRadialGradient(0, 0, size * 0.08, 0, 0, haloR);
    halo.addColorStop(0, rgba(rgb, 0.5));
    halo.addColorStop(0.55, rgba(rgb, 0.18));
    halo.addColorStop(1, rgba(rgb, 0));
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, 0, haloR, 0, Math.PI * 2);
    ctx.fill();
  }

  if (focusConfig.mode === 'dot') {
    const r = size * 0.24;
    ctx.shadowColor = rgba(rgb, 0.75);
    ctx.shadowBlur = Math.max(6, Math.round(24 * scaleFactor));
    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();

    // Subtle colored ring around core dot
    ctx.lineWidth = Math.max(2, Math.round(5 * scaleFactor));
    ctx.strokeStyle = rgba(rgb, 0.9);
    ctx.beginPath();
    ctx.arc(0, 0, r * 1.55, 0, Math.PI * 2);
    ctx.stroke();
  } else if (focusConfig.mode === 'ring') {
    const outerR = size * 0.44;
    const innerR = size * 0.12;
    ctx.shadowColor = rgba(rgb, 0.7);
    ctx.shadowBlur = Math.max(4, Math.round(18 * scaleFactor));

    ctx.lineWidth = Math.max(2, Math.round(6 * scaleFactor));
    ctx.strokeStyle = rgba(rgb, 0.95);
    ctx.beginPath();
    ctx.arc(0, 0, outerR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.lineWidth = Math.max(1.5, Math.round(3 * scaleFactor));
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.8)';
    ctx.beginPath();
    ctx.arc(0, 0, outerR * 0.64, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = '#FFFFFF';
    ctx.beginPath();
    ctx.arc(0, 0, innerR, 0, Math.PI * 2);
    ctx.fill();
  } else {
    // Default: crisp iOS-style Apple emoji image
    const emoji = extractPrimaryEmoji(focusConfig.emoji);
    const cached = emojiCache.get(emoji);

    ctx.shadowColor = 'rgba(0, 0, 0, 0.42)';
    ctx.shadowBlur = Math.max(3, Math.round(16 * scaleFactor));
    ctx.shadowOffsetY = Math.max(1, Math.round(4 * scaleFactor));

    if (cached && cached.complete && cached.naturalWidth > 0) {
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(cached, -size / 2, -size / 2, size, size);
    } else {
      // Trigger async Apple PNG load if not yet requested, and draw native fallback meanwhile
      if (!emojiCache.has(emoji) && !emojiPromises.has(emoji)) {
        ensureFocusEmojiLoaded(emoji, onEmojiLoaded);
      }
      ctx.font = `${Math.round(size * 0.88)}px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillText(emoji, 0, size * 0.04);
    }
  }

  ctx.restore();
}
