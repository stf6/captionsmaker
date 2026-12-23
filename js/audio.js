// Meditative Ambient Music Generator + Custom Audio Track Engine
// Supports both live preview playback and deterministic OfflineAudioContext rendering for MP4 export.

let liveCtx = null;
let liveMasterGain = null;
let liveNodes = [];
let decodedCustomBuffer = null;

function createPinkNoiseBuffer(audioCtx, durationSec) {
  const sampleRate = audioCtx.sampleRate;
  const length = Math.max(sampleRate, Math.ceil(sampleRate * Math.min(durationSec, 12)));
  const buffer = audioCtx.createBuffer(2, length, sampleRate);

  for (let ch = 0; ch < 2; ch++) {
    const out = buffer.getChannelData(ch);
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    // Deterministic PRNG so exports and previews sound consistent
    let seed = 1337 + ch * 7919;
    for (let i = 0; i < length; i++) {
      seed = (seed * 16807) % 2147483647;
      const white = (seed / 2147483647) * 2 - 1;
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.96900 * b2 + white * 0.1538520;
      b3 = 0.86650 * b3 + white * 0.3104856;
      b4 = 0.55000 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.0168980;
      out[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.04;
      b6 = white * 0.115926;
    }
  }
  return buffer;
}

function buildAmbientGraph(audioCtx, destNode, preset, startTime, durationSec, volume, fadeEdges, customOffset = 0) {
  const createdNodes = [];
  const master = audioCtx.createGain();
  const targetGain = Math.max(0.0001, Math.min(1, volume));

  const fadeDur = fadeEdges ? Math.min(1.2, durationSec * 0.25) : 0.04;
  master.gain.setValueAtTime(0.0001, startTime);
  master.gain.exponentialRampToValueAtTime(targetGain, startTime + Math.max(0.03, fadeDur));
  if (durationSec > fadeDur * 2) {
    master.gain.setValueAtTime(targetGain, startTime + durationSec - fadeDur);
    master.gain.exponentialRampToValueAtTime(0.0001, startTime + durationSec);
  }
  master.connect(destNode);
  createdNodes.push(master);

  if (preset === 'custom' && decodedCustomBuffer) {
    const src = audioCtx.createBufferSource();
    src.buffer = decodedCustomBuffer;
    src.loop = true;
    const offset = customOffset % Math.max(0.1, decodedCustomBuffer.duration);
    src.connect(master);
    src.start(startTime, offset, durationSec + 0.05);
    createdNodes.push(src);
    return { master, nodes: createdNodes };
  }

  // Warm lowpass filter for silky meditative tone
  const lpf = audioCtx.createBiquadFilter();
  lpf.type = 'lowpass';
  lpf.frequency.setValueAtTime(preset === 'bowls' ? 1800 : 880, startTime);
  lpf.Q.setValueAtTime(0.8, startTime);
  lpf.connect(master);
  createdNodes.push(lpf);

  // Subtle breathing LFO modulating filter brightness
  const lfo = audioCtx.createOscillator();
  const lfoGain = audioCtx.createGain();
  lfo.type = 'sine';
  lfo.frequency.setValueAtTime(0.14, startTime);
  lfoGain.gain.setValueAtTime(preset === 'bowls' ? 280 : 220, startTime);
  lfo.connect(lfoGain);
  lfoGain.connect(lpf.frequency);
  lfo.start(startTime);
  lfo.stop(startTime + durationSec + 0.1);
  createdNodes.push(lfo, lfoGain);

  const addDroneVoice = (freq, type, gainLevel, panVal = 0) => {
    const osc = audioCtx.createOscillator();
    const g = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, startTime);
    g.gain.setValueAtTime(gainLevel, startTime);

    osc.connect(g);
    if (typeof audioCtx.createStereoPanner === 'function') {
      const panner = audioCtx.createStereoPanner();
      panner.pan.setValueAtTime(panVal, startTime);
      g.connect(panner);
      panner.connect(lpf);
      createdNodes.push(panner);
    } else {
      g.connect(lpf);
    }

    osc.start(startTime);
    osc.stop(startTime + durationSec + 0.1);
    createdNodes.push(osc, g);
  };

  if (preset === 'pad432') {
    // 432Hz-tuned lush warm ambient chord (A2, E3, A3, C#4/B3 shimmer)
    addDroneVoice(108.0, 'sine', 0.34, 0);
    addDroneVoice(162.0, 'triangle', 0.14, -0.25);
    addDroneVoice(216.0, 'sine', 0.22, 0.25);
    addDroneVoice(217.2, 'sine', 0.16, -0.25); // gentle chorus beating
    addDroneVoice(324.0, 'sine', 0.11, 0.4);
    addDroneVoice(432.0, 'sine', 0.08, -0.4);
  } else if (preset === 'theta') {
    // Deep Theta binaural-style warm hum (6 Hz L/R separation + soft sub pad)
    addDroneVoice(136.1, 'sine', 0.32, -0.85); // Left OM frequency
    addDroneVoice(142.1, 'sine', 0.32, 0.85);  // Right +6Hz Theta
    addDroneVoice(68.05, 'sine', 0.24, 0);     // Sub octave warmth
    addDroneVoice(272.2, 'triangle', 0.08, 0.2);
    addDroneVoice(273.0, 'sine', 0.08, -0.2);
  } else if (preset === 'bowls') {
    // Soft ambient base + periodic resonant singing bowl strikes
    addDroneVoice(128.0, 'sine', 0.18, 0);
    addDroneVoice(192.0, 'sine', 0.10, 0.2);

    const bowlNotes = [256, 384, 320, 512, 288];
    const interval = 2.8;
    const count = Math.max(1, Math.ceil(durationSec / interval));

    for (let i = 0; i < count; i++) {
      const hitTime = startTime + i * interval;
      if (hitTime >= startTime + durationSec) break;
      const baseFreq = bowlNotes[i % bowlNotes.length];
      const decay = Math.min(4.2, startTime + durationSec - hitTime + 0.4);

      [1, 2.756, 5.404].forEach((ratio, hIdx) => {
        const osc = audioCtx.createOscillator();
        const g = audioCtx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseFreq * ratio, hitTime);
        const peak = hIdx === 0 ? 0.24 : hIdx === 1 ? 0.09 : 0.03;
        g.gain.setValueAtTime(0.0001, hitTime);
        g.gain.linearRampToValueAtTime(peak, hitTime + 0.09);
        g.gain.exponentialRampToValueAtTime(0.0001, hitTime + decay);
        osc.connect(g);
        g.connect(lpf);
        osc.start(hitTime);
        osc.stop(hitTime + decay + 0.05);
        createdNodes.push(osc, g);
      });
    }
  } else if (preset === 'rain') {
    // Gentle pink noise rain + warm distant meditative drone
    const noiseBuf = createPinkNoiseBuffer(audioCtx, durationSec);
    const noiseSrc = audioCtx.createBufferSource();
    noiseSrc.buffer = noiseBuf;
    noiseSrc.loop = true;

    const rainFilter = audioCtx.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.setValueAtTime(950, startTime);
    rainFilter.Q.setValueAtTime(0.55, startTime);

    const rainGain = audioCtx.createGain();
    rainGain.gain.setValueAtTime(0.65, startTime);

    noiseSrc.connect(rainFilter);
    rainFilter.connect(rainGain);
    rainGain.connect(master);
    noiseSrc.start(startTime);
    noiseSrc.stop(startTime + durationSec + 0.1);
    createdNodes.push(noiseSrc, rainFilter, rainGain);

    addDroneVoice(110.0, 'sine', 0.25, 0);
    addDroneVoice(165.0, 'sine', 0.14, -0.3);
    addDroneVoice(220.0, 'sine', 0.12, 0.3);
  }

  return { master, nodes: createdNodes };
}

export async function loadCustomAudioFile(file) {
  const arrayBuf = await file.arrayBuffer();
  const tempCtx = new (window.AudioContext || window.webkitAudioContext)();
  try {
    decodedCustomBuffer = await tempCtx.decodeAudioData(arrayBuf.slice(0));
    return {
      name: file.name,
      duration: decodedCustomBuffer.duration,
    };
  } finally {
    tempCtx.close().catch(() => {});
  }
}

export function hasCustomAudioBuffer() {
  return Boolean(decodedCustomBuffer);
}

export function clearCustomAudioBuffer() {
  decodedCustomBuffer = null;
}

export function stopLiveAmbient() {
  if (liveMasterGain && liveCtx) {
    try {
      const now = liveCtx.currentTime;
      liveMasterGain.gain.cancelScheduledValues(now);
      liveMasterGain.gain.setTargetAtTime(0.0001, now, 0.03);
    } catch {
      // ignore
    }
  }
  const nodesToStop = liveNodes;
  liveNodes = [];
  liveMasterGain = null;

  setTimeout(() => {
    nodesToStop.forEach((n) => {
      try {
        if (typeof n.stop === 'function') n.stop();
        if (typeof n.disconnect === 'function') n.disconnect();
      } catch {
        // ignore already stopped
      }
    });
  }, 120);
}

export function startLiveAmbient(musicConfig, remainingDuration = 60) {
  stopLiveAmbient();
  if (!musicConfig || musicConfig.preset === 'none') return;
  if (musicConfig.preset === 'custom' && !decodedCustomBuffer) return;

  if (!liveCtx || liveCtx.state === 'closed') {
    liveCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  if (liveCtx.state === 'suspended') {
    liveCtx.resume().catch(() => {});
  }

  const dur = Math.max(2, remainingDuration);
  const { master, nodes } = buildAmbientGraph(
    liveCtx,
    liveCtx.destination,
    musicConfig.preset,
    liveCtx.currentTime + 0.02,
    dur,
    (musicConfig.volume ?? 45) / 100,
    Boolean(musicConfig.fadeEdges),
    musicConfig.customOffset || 0
  );

  liveMasterGain = master;
  liveNodes = nodes;
}

export function updateLiveAmbientVolume(volumePercent) {
  if (liveMasterGain && liveCtx) {
    const val = Math.max(0.0001, Math.min(1, volumePercent / 100));
    liveMasterGain.gain.setTargetAtTime(val, liveCtx.currentTime, 0.05);
  }
}

export async function renderAmbientAudioBuffer(musicConfig, durationSec, sampleRate = 44100) {
  if (!musicConfig || musicConfig.preset === 'none') return null;
  if (musicConfig.preset === 'custom' && !decodedCustomBuffer) return null;

  const length = Math.max(sampleRate, Math.ceil(durationSec * sampleRate));
  const offline = new OfflineAudioContext(2, length, sampleRate);

  buildAmbientGraph(
    offline,
    offline.destination,
    musicConfig.preset,
    0,
    durationSec,
    (musicConfig.volume ?? 45) / 100,
    Boolean(musicConfig.fadeEdges),
    musicConfig.customOffset || 0
  );

  return await offline.startRendering();
}
