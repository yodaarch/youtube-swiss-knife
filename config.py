from pathlib import Path
import os
import sys

APP_NAME = "YouTube Swiss Knife"
IS_FROZEN = bool(getattr(sys, "frozen", False))
BUNDLE_ROOT = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent))
ROOT = Path(sys.executable).resolve().parent if IS_FROZEN else Path(__file__).resolve().parent
DATA_DIR = ROOT / "data"
BIN_DIR = ROOT / "bin"
LOCALE_DIR = BUNDLE_ROOT / "locales"
REQUIRED_PACKAGES = {"yt_dlp": "yt-dlp[default,deno]", "customtkinter": "customtkinter", "PIL": "pillow"}
UPDATE_CHECK_TTL = 24 * 60 * 60
DEFAULT_SETTINGS = {
    "theme": "obsidian", "ui_template": "standard", "language": "en", "pro_mode": False,
    "default_download_dir": str(ROOT / "downloads"), "default_preset": "1080p MP4",
    "default_export_format": "csv", "include_titles_on_export": True,
    "max_concurrent_downloads": 2, "concurrent_fragments": 4, "retries": 5,
    "use_download_archive": True,
    "filename_template": "%(title)s [%(id)s].%(ext)s",
    "gemini_model": "gemini-3.8-flash",
}
