# YouTube Swiss Knife

Windows desktop utility for fetching video lists, organizing downloads, and exporting metadata, subtitles, and comments.

## Run

Run `YouTube Swiss Knife.exe` from the latest `dist/package-*/YouTube Swiss Knife` folder after building. The distributed app includes its Python runtime and libraries, so Python is not needed on the destination PC. Its user data and optional tools are stored beside the executable. Packaged builds do not install or upgrade Python packages at launch; use a newly built app version to update them.

## Download and export

Paste a YouTube URL, a supported yt-dlp site URL, or search words, then choose Fetch. Use the content selector for channel videos, Shorts, or live streams. Select rows for downloads or batch transcript exports. Import URLs from a UTF-8 `.txt` file with one URL per line; blank lines and lines beginning with `#` are ignored. Comment export is capped at 1,000 comments per video.

The fetch and export paths use yt-dlp. Site support and available metadata depend on the site and whether it permits access. Private, age-restricted, or member-only videos may require cookies configured in Settings.

## Optional AI summary

Choose Gemini or Ollama in Settings, then select a video and click **AI Summary**. Gemini requires a user-provided API key. Ollama requires a running local server and an installed model. The app only fetches a transcript and sends it to the selected provider after the user clicks the summary action. With Ollama, the transcript stays on the local machine.

## Build a Windows executable

Install PyInstaller only when creating a build, then run:

```powershell
python -m pip install pyinstaller
python scripts/build_exe.py
```

The self-contained app folder is created under `dist/package-*/YouTube Swiss Knife`. Copy the entire folder when moving the app; keep its `_internal` folder with the executable. The helper does not install packages itself. Building requires Python and the packages listed in `requirements.txt` on the build PC.
