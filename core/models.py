from dataclasses import dataclass, field
from typing import Optional

@dataclass
class VideoItem:
    index: int
    video_id: str
    title: str
    url: str
    channel: str = ""
    views: Optional[int] = None
    likes: Optional[int] = None
    duration: Optional[int] = None
    upload_date: Optional[str] = None
    filesize_approx: Optional[int] = None
    thumbnail_url: Optional[str] = None
    media_type: str = "video"
    selected: bool = False

@dataclass
class ChannelInfo:
    name: str = ""
    url: str = ""
    subscribers: Optional[int] = None
    description: str = ""
    source_kind: str = "generic"

@dataclass
class DownloadJob:
    job_id: str
    video_id: str
    title: str
    url: str
    output_dir: str
    preset_id: str = "1080p"
    quality: str = "1080"
    format_ext: str = "mp4"
    clip_start: Optional[float] = None
    clip_end: Optional[float] = None
    status: str = "queued"
    progress: float = 0.0
    speed: str = ""
    eta: str = ""
    filesize_bytes: Optional[int] = None
    filepath: Optional[str] = None
    error_code: Optional[str] = None
    error_message: Optional[str] = None
    created_at: str = ""
    completed_at: Optional[str] = None

@dataclass
class AppSettings:
    theme: str = "obsidian"
    ui_template: str = "standard"
    language: str = "en"
    pro_mode: bool = False
    default_download_dir: str = "downloads"
    default_preset: str = "1080p MP4"
    default_export_format: str = "csv"
    include_titles_on_export: bool = True
    max_concurrent_downloads: int = 2
    concurrent_fragments: int = 4
    retries: int = 5
    use_download_archive: bool = True
    cookie_source: str = "none"
    cookie_file_path: str = ""
    proxy_url: str = ""
    filename_template: str = "%(title)s [%(id)s].%(ext)s"
    sponsorblock_mode: str = "off"
    sponsorblock_categories: list = field(default_factory=list)
    embed_chapters: bool = True
    split_chapters: bool = False
    embed_metadata: bool = True
    embed_thumbnail: bool = True
    embed_subtitles: bool = False
    preferred_audio_lang: str = "default"
    preferred_sub_langs: list = field(default_factory=lambda: ["en", "fr", "ar", "es"])
    clipboard_watcher: bool = True
    notify_on_complete: bool = True
    ai_provider: str = "none"
    gemini_api_key: str = ""
    gemini_model: str = "gemini-3.8-flash"
    ollama_url: str = "http://localhost:11434"
    ollama_model: str = "llama3.2"
