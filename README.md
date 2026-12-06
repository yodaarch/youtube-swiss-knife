# YouTube Swiss Knife v2

A fast, GPU-accelerated desktop utility built with **Tauri v2 (Rust + TypeScript + WebView2/WebKit)** for browsing YouTube channels, playlists, and searches, inspecting streams, managing concurrent video/audio downloads, exporting metadata/subtitles/comments, analyzing channels, and summarizing transcripts with AI.

---

## Quick Start — Windows (1-Click, No Dev Tools Needed)

1. Open the [**Releases**](https://github.com/yodaarch/youtube-swiss-knife/releases/latest) page and download **`YouTube-Swiss-Knife-v2.0.0-win64.exe`**.
2. Double-click the `.exe` to launch *(Windows 10/11 already includes Edge WebView2 — no Python, Node, or Rust required)*.
3. On a fresh PC without `yt-dlp` or `ffmpeg`, click **Verify / Update** in the top-right bar once — the app automatically downloads standalone `yt-dlp.exe`, `ffmpeg.exe`, and `ffprobe.exe` into your local app data folder.

---

## Run or Build from Terminal (Developers)

### Windows (PowerShell)

**1. Install prerequisites** *(skip any you already have)*:

```powershell
winget install --id Git.Git -e
winget install --id OpenJS.NodeJS.LTS -e
winget install --id Rustlang.Rustup -e
# Visual Studio C++ Build Tools (select "Desktop development with C++"):
winget install --id Microsoft.VisualStudio.2022.BuildTools -e
```

*(Restart your terminal after installing Rust and Node so `cargo` and `npm` are on your `PATH`.)*

**2. Clone and run:**

```powershell
git clone https://github.com/yodaarch/youtube-swiss-knife.git
cd youtube-swiss-knife
npm install
npm run tauri dev
```

**3. Build a standalone `.exe`:**

```powershell
npm run tauri build -- --no-bundle
# Output: src-tauri\target\release\youtube-swiss-knife.exe
```

*(Omit `-- --no-bundle` if you also want an NSIS Windows installer.)*

---

### Linux (Ubuntu / Debian, Fedora, Arch)

**1. Install system dependencies, `ffmpeg`, Node.js, and Rust:**

- **Ubuntu / Debian:**
  ```bash
  sudo apt update
  sudo apt install -y build-essential curl wget file git pkg-config \
    libssl-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
    ffmpeg nodejs npm
  ```
- **Fedora:**
  ```bash
  sudo dnf install -y @development-tools curl wget file git pkg-config \
    openssl-devel webkit2gtk4.1-devel libappindicator-gtk3-devel librsvg2-devel \
    ffmpeg nodejs npm
  ```
- **Arch Linux:**
  ```bash
  sudo pacman -S --needed base-devel curl wget file git pkgconf \
    openssl webkit2gtk-4.1 libappindicator-gtk3 librsvg \
    ffmpeg nodejs npm
  ```

Install **Rust (`rustup`)** if not already installed:

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source "$HOME/.cargo/env"
```

**2. Clone and run:**

```bash
git clone https://github.com/yodaarch/youtube-swiss-knife.git
cd youtube-swiss-knife
npm install
npm run tauri dev
```

**3. Build a release binary / AppImage / `.deb`:**

```bash
npm run tauri build
# Binary: src-tauri/target/release/youtube-swiss-knife
# Bundles: src-tauri/target/release/bundle/
```

*(Click **Verify / Update** inside the app to download the latest standalone `yt-dlp` binary automatically, or install `yt-dlp` via your package manager.)*

---

## Features

- **GPU-Accelerated 60/120fps UI:** Smooth transitions across integrated **Explorer · Queue & History · Analytics · Settings** views.
- **8 Color Themes & 3 UI Layout Templates:** *Obsidian Red*, *Midnight Blue*, *Emerald Dark*, *Violet Studio*, *Amber Carbon*, *Daylight Red*, *Nordic Frost*, *System Auto*, plus *Standard Studio*, *Compact / Dense*, and *Focus / Wide Table* — live `< 1 ms` switching in **Settings → Themes & Templates**.
- **Video & Audio Presets:** `Best Available (4K)`, `1080p MP4`, `720p MP4`, `Compact 480p`, `MP3 320k`, `M4A (AAC)`, `Opus`, `FLAC (Lossless)`, and `Clip to GIF`.
- **Stream / Format Picker:** Inspect every video & audio stream (resolution, codec, FPS, bitrate, exact size) and download any specific format.
- **Full `yt-dlp` Power:** Concurrent queue, SponsorBlock (`mark` / `remove`), chapters, split chapters, metadata, cover art, embedded subtitles, bandwidth rate limit, filename template presets, duplicate-skip `archive.txt`, browser/`cookies.txt` auth, and HTTP/SOCKS proxy.
- **Exports & Analytics:** Export lists (`CSV`, `JSON`, `TXT`, `Markdown`), batch transcripts (`.txt`, `.srt`), up to 1,000 comments per video, HD thumbnails, keyword frequency bars, and top-video rankings.
- **Optional AI Summaries (Gemini or Local Ollama):** Choose summary style (*Executive Bullets*, *Detailed Study Notes*, *Action Items*, *French*, *Arabic*) with one-click Copy and Save `.md`.
- **Multi-Language UI:** English (`EN`), French (`FR`), and Arabic (`AR`).

## Keyboard Shortcuts (Explorer)

| Shortcut | Action |
|---|---|
| `Space` | Toggle checkbox on focused video |
| `Ctrl + A` | Select all filtered videos |
| `Delete` | Remove selected / focused video(s) |
| `Ctrl + Z` | Undo last removal |
| `Double-click` | Open video in browser |
| `Right-click` | Quick context menu (Download, Pick Format, AI Summary, Copy URL/Title, Subtitles, Comments) |

---

## Legacy Python Version

The original Python + CustomTkinter implementation is archived on the [`legacy-python`](https://github.com/yodaarch/youtube-swiss-knife/tree/legacy-python) branch.
