import { state, parseCaptionSegments } from './state.js?v=8';
import { drawHypnoOverlay } from './overlays.js?v=8';
import { drawCenterFocusPoint, getFocusVisualHeight } from './focusPoint.js?v=8';

export function drawDemoBackground(ctx, demoStyle, sourceTime, width, height) {
  const t = sourceTime * (demoStyle.speed || 1) + (demoStyle.phase || 0);
  const grad = ctx.createLinearGradient(
    width * (0.2 + 0.2 * Math.sin(t * 0.7)),
    0,
    width * (0.8 + 0.2 * Math.cos(t * 0.6)),
    height
  );
  grad.addColorStop(0, demoStyle.c1);
  grad.addColorStop(0.55, demoStyle.c2);
  grad.addColorStop(1, demoStyle.c3);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, width, height);

  const orbs = demoStyle.orbs || 5;
  for (let i = 0; i < orbs; i++) {
    const angle = t * (0.5 + i * 0.17) + i * 1.9;
    const x = width * (0.5 + 0.38 * Math.cos(angle));
    const y = height * (0.5 + 0.36 * Math.sin(angle * 0.85 + i));
    const r = Math.min(width, height) * (0.18 + 0.09 * Math.sin(t + i));

    const rg = ctx.createRadialGradient(x, y, r * 0.05, x, y, r);
    rg.addColorStop(0, demoStyle.glow || 'rgba(255, 224, 200, 0.34)');
    rg.addColorStop(1, 'rgba(255, 224, 200, 0)');
    ctx.fillStyle = rg;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function drawVideoCover(ctx, videoEl, width, height) {
  const vw = videoEl?.videoWidth;
  const vh = videoEl?.videoHeight;
  if (!vw || !vh || videoEl.readyState < 2) {
    return false;
  }

  const targetRatio = width / height;
  const videoRatio = vw / vh;

  let sx = 0;
  let sy = 0;
  let sw = vw;
  let sh = vh;

  if (videoRatio > targetRatio) {
    sw = vh * targetRatio;
    sx = (vw - sw) / 2;
  } else {
    sh = vw / targetRatio;
    sy = (vh - sh) / 2;
  }

  ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, width, height);
  return true;
}

function measureTextSpaced(ctx, text, spacing) {
  if (!spacing) return ctx.measureText(text).width;
  const chars = Array.from(text);
  let total = 0;
  for (let i = 0; i < chars.length; i++) {
    total += ctx.measureText(chars[i]).width;
    if (i < chars.length - 1) total += spacing;
  }
  return total;
}

function drawTextSpaced(ctx, text, x, y, spacing) {
  if (!spacing) {
    ctx.fillText(text, x, y);
    return;
  }
  const chars = Array.from(text);
  let cursorX = x;
  for (let i = 0; i < chars.length; i++) {
    ctx.fillText(chars[i], cursorX, y);
    cursorX += ctx.measureText(chars[i]).width + spacing;
  }
}

function wrapWordsIntoLines(ctx, words, maxWidth, spaceWidth, spacing) {
  const lines = [];
  let currentLine = [];
  let currentWidth = 0;

  for (const word of words) {
    const wWidth = measureTextSpaced(ctx, word.display, spacing);
    const addedWidth = currentLine.length === 0 ? wWidth : spaceWidth + wWidth;

    if (currentLine.length > 0 && currentWidth + addedWidth > maxWidth) {
      lines.push({ words: currentLine, width: currentWidth });
      currentLine = [{ ...word, width: wWidth }];
      currentWidth = wWidth;
    } else {
      currentLine.push({ ...word, width: wWidth });
      currentWidth += addedWidth;
    }
  }

  if (currentLine.length > 0) {
    lines.push({ words: currentLine, width: currentWidth });
  }

  return lines;
}

export function drawCaptionWords(ctx, words, width, height, localTime = 0) {
  if (!words || words.length === 0) return;

  const style = state.style;
  const focus = state.focus;
  const scaleFactor = Math.min(width, height) / 1080;
  const fontSize = Math.max(12, Math.round(style.fontSize * scaleFactor));
  const spacing = style.letterSpacing * scaleFactor;

  ctx.save();

  const fontSpec = `${style.fontWeight} ${fontSize}px "${style.fontFamily}", Georgia, serif`;
  ctx.font = fontSpec;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  const maxLineWidth = width * 0.86;
  const longestWordW = Math.max(...words.map((w) => measureTextSpaced(ctx, w.display, spacing)));
  let fitScale = 1;
  if (longestWordW > maxLineWidth) {
    fitScale = maxLineWidth / longestWordW;
  }

  let popScale = 1;
  if (style.popAnim) {
    const p = Math.min(1, Math.max(0, localTime / 0.13));
    const eased = 1 - Math.pow(1 - p, 3);
    popScale = 0.92 + 0.08 * eased;
  }

  const spaceWidth = ctx.measureText(' ').width + spacing;
  const lines = wrapWordsIntoLines(ctx, words, maxLineWidth / fitScale, spaceWidth, spacing);
  const lineHeight = fontSize * 1.18;
  const totalTextHeight = lines.length * lineHeight;
  const totalScale = fitScale * popScale;
  const scaledHalfTextH = (totalTextHeight * fitScale) / 2;

  const centerX = width / 2;
  let centerY = (style.posY / 100) * height;

  // When Center Focus Point is enabled, automatically run captions cleanly BELOW the focus point!
  if (focus && focus.enabled) {
    const focusVisualH = getFocusVisualHeight(focus, width, height);
    const gapPx = Math.round((focus.captionGap ?? 52) * scaleFactor);
    const fineShift = ((style.posY - 50) / 100) * height * 0.5;
    const desiredY = height / 2 + focusVisualH / 2 + gapPx + scaledHalfTextH + fineShift;
    const minY = height / 2 + focusVisualH / 2 + Math.round(12 * scaleFactor) + scaledHalfTextH;
    const maxY = height - scaledHalfTextH - Math.round(28 * scaleFactor);
    centerY = Math.min(Math.max(desiredY, minY), Math.max(minY, maxY));
  }

  ctx.translate(centerX, centerY);
  if (totalScale !== 1) {
    ctx.scale(totalScale, totalScale);
  }

  const shadowAlpha = (style.shadowStrength / 100) * 0.65;
  if (shadowAlpha > 0) {
    ctx.shadowColor = `rgba(0, 0, 0, ${shadowAlpha.toFixed(3)})`;
    ctx.shadowBlur = Math.max(2, Math.round(18 * scaleFactor));
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = Math.max(1, Math.round(4 * scaleFactor));
  } else {
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;
  }

  lines.forEach((line, idx) => {
    const y = -totalTextHeight / 2 + lineHeight * (idx + 0.5);
    let x = -line.width / 2;

    line.words.forEach((w, wIdx) => {
      ctx.fillStyle = w.color || '#FFFFFF';
      drawTextSpaced(ctx, w.display, x, y, spacing);
      x += w.width + (wIdx < line.words.length - 1 ? spaceWidth : 0);
    });
  });

  ctx.restore();
}

export function renderFrame(
  ctx,
  width,
  height,
  activeItem,
  fallbackTime = 0,
  activeVideoEl = null,
  options = {}
) {
  const { fallbackVideoCanvas = null, onEmojiLoaded = null } = options;

  if (!activeItem) {
    ctx.clearRect(0, 0, width, height);
    drawDemoBackground(
      ctx,
      {
        c1: '#8e5a42',
        c2: '#6b4232',
        c3: '#2f1d18',
        glow: 'rgba(255, 195, 165, 0.25)',
        speed: 0.2,
        phase: 0.4,
        orbs: 4,
      },
      fallbackTime,
      width,
      height
    );

    if (state.style.dimBg) {
      ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
      ctx.fillRect(0, 0, width, height);
    }

    drawHypnoOverlay(ctx, width, height, fallbackTime, state.overlay);
    drawCenterFocusPoint(ctx, width, height, fallbackTime, state.focus, onEmojiLoaded);

    const { segments } = parseCaptionSegments();
    const previewWords = segments[0]?.words || [];
    drawCaptionWords(ctx, previewWords, width, height, 0.5);
    return false;
  }

  const { entry, localTime, globalTime } = activeItem;
  const sourceTime = entry.clipStart + localTime;
  let drewFreshVideo = false;

  if (entry.clip.isDemo) {
    drawDemoBackground(ctx, entry.clip.demoStyle, sourceTime, width, height);
    drewFreshVideo = true;
  } else if (activeVideoEl && drawVideoCover(ctx, activeVideoEl, width, height)) {
    drewFreshVideo = true;
  } else if (fallbackVideoCanvas && fallbackVideoCanvas.width > 0 && fallbackVideoCanvas.height > 0) {
    // Hold the last valid decoded video frame across brief switch ticks -> ZERO black flashes!
    ctx.drawImage(fallbackVideoCanvas, 0, 0, width, height);
  } else {
    ctx.fillStyle = '#0e0e14';
    ctx.fillRect(0, 0, width, height);
  }

  if (state.style.dimBg) {
    ctx.fillStyle = 'rgba(0, 0, 0, 0.24)';
    ctx.fillRect(0, 0, width, height);
  }

  const tOverlay = globalTime ?? sourceTime;
  drawHypnoOverlay(ctx, width, height, tOverlay, state.overlay);
  drawCenterFocusPoint(ctx, width, height, tOverlay, state.focus, onEmojiLoaded);
  drawCaptionWords(ctx, entry.words, width, height, localTime);

  return drewFreshVideo;
}
