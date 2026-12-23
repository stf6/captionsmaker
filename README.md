# CaptionsMaker

A 100% browser-based multi-clip caption video editor hosted on GitHub Pages — zero backend, zero uploads to external servers.

**Live App:** [https://stf6.github.io/captionsmaker/](https://stf6.github.io/captionsmaker/)

## Features

- **Multi-Clip Import & Ordering:** Drag and drop multiple video clips (`.mp4`, `.mov`, `.webm`), reorder, duplicate, or auto-loop clips when your caption has more segments than clips.
- **Global Auto-Trim + Draggable Trim Window Slider:** Set a uniform clip duration (e.g. `1.0s`) and slide the highlighted pink window across each clip's timeline to pick the exact moment you want. Turn off global auto-trim to set individual lengths per clip.
- **Auto-Split Captions:** Paste your full script into one text field and automatically split it by `1`, `2`, `3`, or `4` words per clip—or `1 line per clip`.
- **Per-Word Color Styling:** Click any word chip below the text box to toggle between white (`#FFFFFF`) and signature pink (`#F47AD4`), or paint individual words with quick swatches or a custom color picker.
- **Editorial Serif Typography:** Preloaded with `Libre Baskerville`, `Playfair Display`, `DM Serif Display`, `Cormorant Garamond`, `Georgia`, and `Inter`, plus font size, vertical position, drop shadow, letter spacing, and pop-in animation controls.
- **Local Video Export:** Exports directly in-browser to `.mp4` (H.264 via WebCodecs + `mp4-muxer`) with an automatic `MediaRecorder` fallback (also used when keeping original clip audio).
- **Instant Demo Mode:** Click **Try Demo Clips** to preview and export right away without uploading footage.
