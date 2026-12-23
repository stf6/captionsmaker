// Procedural hypnotic overlays rendered directly on HTML5 Canvas
// Scales cleanly across any preview/export resolution and aspect ratio.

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

function drawHypnoSpiral(ctx, width, height, t, cfg, rgb) {
  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.hypot(width, height) * 0.62;
  const arms = Math.max(2, Math.min(12, Math.round(cfg.density || 6)));
  const turns = 2.6;
  const dir = cfg.reverse ? -1 : 1;
  const rot = t * (cfg.speed || 1) * 1.45 * dir;
  const baseLine = Math.max(2, Math.min(width, height) * 0.012);

  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(rot);

  // Soft center glow
  const glow = ctx.createRadialGradient(0, 0, 0, 0, 0, maxR * 0.55);
  glow.addColorStop(0, rgba(rgb, 0.35));
  glow.addColorStop(1, rgba(rgb, 0));
  ctx.fillStyle = glow;
  ctx.beginPath();
  ctx.arc(0, 0, maxR * 0.55, 0, Math.PI * 2);
  ctx.fill();

  const steps = 90;
  for (let arm = 0; arm < arms; arm++) {
    const startAngle = (arm / arms) * Math.PI * 2;
    ctx.beginPath();
    for (let i = 0; i <= steps; i++) {
      const p = i / steps;
      const angle = startAngle + p * Math.PI * 2 * turns;
      const r = Math.pow(p, 1.08) * maxR;
      const x = Math.cos(angle) * r;
      const y = Math.sin(angle) * r;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = rgba(rgb, arm % 2 === 0 ? 0.9 : 0.45);
    ctx.lineWidth = baseLine * (arm % 2 === 0 ? 1.35 : 0.7);
    ctx.lineCap = 'round';
    ctx.stroke();
  }

  ctx.restore();
}

function drawPulseRings(ctx, width, height, t, cfg, rgb) {
  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.hypot(width, height) * 0.6;
  const ringCount = Math.max(4, Math.min(16, Math.round((cfg.density || 6) * 1.4)));
  const dir = cfg.reverse ? -1 : 1;
  const phase = (t * (cfg.speed || 1) * 0.38 * dir) % 1;
  const baseLine = Math.max(2, Math.min(width, height) * 0.008);

  ctx.save();
  ctx.translate(cx, cy);

  for (let i = 0; i < ringCount; i++) {
    let p = (i / ringCount + phase) % 1;
    if (p < 0) p += 1;

    // Exponential radial spacing creates hypnotic depth
    const r = Math.pow(p, 1.55) * maxR;
    const edgeFade = Math.sin(p * Math.PI);
    const alpha = 0.85 * edgeFade;

    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(rgb, alpha);
    ctx.lineWidth = baseLine * (0.5 + 1.8 * p);
    ctx.stroke();
  }

  ctx.restore();
}

function drawVortexTunnel(ctx, width, height, t, cfg, rgb) {
  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.hypot(width, height) * 0.62;
  const layers = Math.max(6, Math.min(18, Math.round((cfg.density || 6) * 2)));
  const sides = 6;
  const dir = cfg.reverse ? -1 : 1;
  const flow = (t * (cfg.speed || 1) * 0.35 * dir) % 1;
  const baseLine = Math.max(1.5, Math.min(width, height) * 0.006);

  ctx.save();
  ctx.translate(cx, cy);

  for (let i = 0; i < layers; i++) {
    let p = (i / layers + flow) % 1;
    if (p < 0) p += 1;

    const r = Math.pow(p, 1.8) * maxR;
    const twist = p * Math.PI * 1.3 * dir + t * (cfg.speed || 1) * 0.4 * dir;
    const alpha = Math.sin(p * Math.PI) * 0.85;

    ctx.save();
    ctx.rotate(twist);
    ctx.beginPath();
    for (let s = 0; s <= sides; s++) {
      const a = (s / sides) * Math.PI * 2;
      const x = Math.cos(a) * r;
      const y = Math.sin(a) * r;
      if (s === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = rgba(rgb, alpha);
    ctx.lineWidth = baseLine * (0.6 + 1.6 * p);
    ctx.stroke();
    ctx.restore();
  }

  ctx.restore();
}

function drawSacredMandala(ctx, width, height, t, cfg, rgb) {
  const cx = width / 2;
  const cy = height / 2;
  const minDim = Math.min(width, height);
  const petals = Math.max(6, Math.min(16, Math.round((cfg.density || 6) * 1.5)));
  const dir = cfg.reverse ? -1 : 1;
  const rot = t * (cfg.speed || 1) * 0.35 * dir;
  const breathe = 1 + 0.07 * Math.sin(t * (cfg.speed || 1) * 1.6);
  const radius = minDim * 0.32 * breathe;
  const baseLine = Math.max(1.5, minDim * 0.004);

  ctx.save();
  ctx.translate(cx, cy);

  // Outer rotating petal ring
  ctx.save();
  ctx.rotate(rot);
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    const x = Math.cos(a) * (radius * 0.52);
    const y = Math.sin(a) * (radius * 0.52);
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.52, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(rgb, 0.55);
    ctx.lineWidth = baseLine;
    ctx.stroke();
  }
  ctx.restore();

  // Counter-rotating inner ring
  ctx.save();
  ctx.rotate(-rot * 1.4);
  for (let i = 0; i < petals; i++) {
    const a = (i / petals) * Math.PI * 2;
    const x = Math.cos(a) * (radius * 0.28);
    const y = Math.sin(a) * (radius * 0.28);
    ctx.beginPath();
    ctx.arc(x, y, radius * 0.28, 0, Math.PI * 2);
    ctx.strokeStyle = rgba(rgb, 0.78);
    ctx.lineWidth = baseLine * 0.9;
    ctx.stroke();
  }
  ctx.restore();

  // Outer halo
  ctx.beginPath();
  ctx.arc(0, 0, radius * 1.04, 0, Math.PI * 2);
  ctx.strokeStyle = rgba(rgb, 0.45);
  ctx.lineWidth = baseLine * 1.2;
  ctx.stroke();

  ctx.restore();
}

function drawDreamyAura(ctx, width, height, t, cfg, rgb) {
  const cx = width / 2;
  const cy = height / 2;
  const maxR = Math.hypot(width, height) * 0.65;
  const speed = cfg.speed || 1;
  const pulse = 0.5 + 0.5 * Math.sin(t * speed * 1.3);

  // Breathing edge vignette tinted with overlay color
  const vig = ctx.createRadialGradient(cx, cy, maxR * 0.22, cx, cy, maxR * 0.95);
  vig.addColorStop(0, rgba(rgb, 0.04));
  vig.addColorStop(0.65, rgba(rgb, 0.2 + 0.12 * pulse));
  vig.addColorStop(1, rgba(rgb, 0.62 + 0.18 * pulse));
  ctx.fillStyle = vig;
  ctx.fillRect(0, 0, width, height);

  // Slow floating light orbs
  const count = Math.max(3, Math.min(10, Math.round(cfg.density || 6)));
  for (let i = 0; i < count; i++) {
    const angle = t * speed * (0.28 + i * 0.06) + i * 2.1;
    const ox = cx + Math.cos(angle) * width * 0.34;
    const oy = cy + Math.sin(angle * 0.8 + i) * height * 0.34;
    const r = Math.min(width, height) * (0.16 + 0.08 * Math.sin(t * speed + i));
    const g = ctx.createRadialGradient(ox, oy, 0, ox, oy, r);
    g.addColorStop(0, rgba(rgb, 0.45));
    g.addColorStop(1, rgba(rgb, 0));
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(ox, oy, r, 0, Math.PI * 2);
    ctx.fill();
  }
}

export function drawHypnoOverlay(ctx, width, height, globalTime, overlayConfig) {
  if (!overlayConfig || overlayConfig.type === 'none' || overlayConfig.opacity <= 0) {
    return;
  }

  const rgb = hexToRgb(overlayConfig.color);

  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, overlayConfig.opacity / 100));
  ctx.globalCompositeOperation = overlayConfig.blendMode || 'screen';

  switch (overlayConfig.type) {
    case 'spiral':
      drawHypnoSpiral(ctx, width, height, globalTime, overlayConfig, rgb);
      break;
    case 'rings':
      drawPulseRings(ctx, width, height, globalTime, overlayConfig, rgb);
      break;
    case 'vortex':
      drawVortexTunnel(ctx, width, height, globalTime, overlayConfig, rgb);
      break;
    case 'mandala':
      drawSacredMandala(ctx, width, height, globalTime, overlayConfig, rgb);
      break;
    case 'aura':
      drawDreamyAura(ctx, width, height, globalTime, overlayConfig, rgb);
      break;
    default:
      break;
  }

  ctx.restore();
}
