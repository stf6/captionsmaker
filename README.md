# CaptionsMaker

A 100% browser-based multi-clip caption video editor hosted on GitHub Pages — zero backend, zero uploads to external servers.

**Live App:** [https://stf6.github.io/captionsmaker/](https://stf6.github.io/captionsmaker/)

## Features

- **Multi-Clip Import & Ordering:** Drag and drop multiple video clips (`.mp4`, `.mov`, `.webm`), reorder, duplicate, or auto-loop clips when your caption has more segments than clips.
- **Global Auto-Trim + Draggable Trim Window Slider:** Set a uniform clip duration (e.g. `1.0s`) and slide the highlighted pink window across each clip's timeline to pick the exact moment you want. Turn off global auto-trim to set individual lengths per clip.
- **Low-Res Edit Proxy:** Edit smoothly at `360p` or `480p` (default) for instant scrubbing and responsive playback while still exporting at crisp `1080p HD` (or `720p` / `480p`).
- **7 Aspect Ratios:** `9:16` (Reels/TikTok), `4:5` (IG Portrait), `3:4` (Editorial), `1:1` (Square), `4:3` (Classic), `16:9` (YouTube), and `21:9` (Cinema Ultrawide).
- **Auto-Split Captions & Per-Word Color Picker:** Paste your full script into one text field and split by `1–4` words per clip or `1 line per clip`. Click any word chip to toggle white/pink or paint individual words with any color.
- **Procedural Hypno Overlays:** Layer continuous animated overlays (`Hypno Spiral`, `Concentric Pulse Rings`, `Vortex Tunnel`, `Sacred Mandala`, `Soft Dreamy Aura`) behind captions with opacity, speed, density, color tint, reverse spin, and blend mode controls.
- **Meditative Ambient Music + Custom Audio:** Built-in WebAudio ambient synth presets (`Warm 432Hz Pad`, `Deep Theta 6Hz Drone`, `Crystal Singing Bowls`, `Pink Rain & Soft Drone`) plus custom `.mp3`/`.wav` upload with volume and smooth edge fades.
- **Smooth, Frame-Accurate Export:** Pre-warms clip decoders, waits for frame readiness, forces clean keyframes at clip cuts, and muxes H.264 video + AAC ambient audio directly into `.mp4` via WebCodecs + `mp4-muxer` (with an automatic `MediaRecorder` fallback).
