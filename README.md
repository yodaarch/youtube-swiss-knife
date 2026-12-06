# YouTube Swiss Knife v2 (Tauri · Rust + TypeScript)

Fast, GPU-accelerated Windows desktop utility built with **Tauri v2 (Rust + TypeScript + Edge WebView2)** for fetching video lists, inspecting streams, organizing concurrent downloads, exporting metadata/subtitles/comments, analyzing channels, and generating AI summaries.

## Highlights

- **60/120fps GPU-Accelerated UI:** Zero Tkinter stutter — instant CSS-variable theme & layout switching, smooth micro-animations, and integrated **Explorer · Queue & History · Analytics · Settings** views.
- **8 Color Themes & 3 UI Layout Templates:** *Obsidian Red*, *Midnight Blue*, *Emerald Dark*, *Violet Studio*, *Amber Carbon*, *Daylight Red*, *Nordic Frost*, *System Auto*, plus *Standard Studio*, *Compact / Dense*, and *Focus / Wide Table*.
- **Video + Audio-Only Presets & Stream Inspector:** `Best Available (4K)`, `1080p MP4`, `720p MP4`, `Compact 480p`, `MP3 320k`, `M4A (AAC)`, `Opus`, `FLAC (Lossless)`, `Clip to GIF`, plus right-click **Pick Exact Format** to inspect codecs, FPS, bitrates, and exact file sizes.
- **Self-Updating `yt-dlp` Engine:** Uses standalone `yt-dlp` (with one-click **Verify / Update**), full SponsorBlock, chapters, metadata, cover art, embedded subtitles, download archive, bandwidth rate limit, cookies, and proxy support.
- **AI Summaries (Gemini / Ollama):** Choose summary style (*Executive Bullets*, *Study Notes*, *Action Items*, *French*, *Arabic*) with one-click Copy and Save `.md`.

## Development

Prerequisites on Windows:
- Node.js 20+
- Rust (`rustup`) + Visual Studio C++ Build Tools (MSVC + Windows SDK)
- `yt-dlp` and `ffmpeg` (auto-detected from `PATH` or installed via **Verify / Update**)

```powershell
npm install
npm run tauri dev      # Run in development mode
npm run tauri build    # Build native Windows executable & NSIS installer
```
