use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoItem {
    pub index: usize,
    pub video_id: String,
    pub title: String,
    pub url: String,
    pub channel: String,
    pub views: Option<u64>,
    pub likes: Option<u64>,
    pub duration: Option<u64>,
    pub upload_date: Option<String>,
    pub filesize_approx: Option<u64>,
    pub thumbnail_url: Option<String>,
    pub media_type: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct ChannelInfo {
    pub name: String,
    pub url: String,
    pub subscribers: Option<u64>,
    pub description: String,
    pub source_kind: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchResponse {
    pub channel: ChannelInfo,
    pub items: Vec<VideoItem>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FormatInfo {
    pub format_id: String,
    pub ext: String,
    pub resolution: String,
    pub fps: Option<f64>,
    pub vcodec: String,
    pub acodec: String,
    pub abr: Option<f64>,
    pub filesize: Option<u64>,
    pub note: String,
    pub is_audio_only: bool,
    pub is_video_only: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadJob {
    pub job_id: String,
    pub video_id: String,
    pub title: String,
    pub url: String,
    pub output_dir: String,
    pub preset: String,
    pub format_id: Option<String>,
    pub clip_start: Option<f64>,
    pub clip_end: Option<f64>,
    pub status: String,
    pub progress: f64,
    pub speed: String,
    pub eta: String,
    pub filepath: Option<String>,
    pub error_message: Option<String>,
    pub created_at: String,
    pub completed_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Bookmark {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolStatus {
    pub ytdlp_ready: bool,
    pub ytdlp_version: String,
    pub ytdlp_path: String,
    pub ffmpeg_ready: bool,
    pub ffmpeg_dir: String,
    pub js_ready: bool,
    pub js_runtime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KeywordCount {
    pub word: String,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnalyticsSummary {
    pub count: usize,
    pub total_views: u64,
    pub average_views: Option<f64>,
    pub median_views: Option<f64>,
    pub total_watch_seconds: u64,
    pub average_duration: Option<f64>,
    pub top_keywords: Vec<KeywordCount>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub theme: String,
    pub ui_template: String,
    pub language: String,
    pub pro_mode: bool,
    pub default_download_dir: String,
    pub default_preset: String,
    pub default_export_format: String,
    pub include_titles_on_export: bool,
    pub max_concurrent_downloads: usize,
    pub concurrent_fragments: usize,
    pub retries: usize,
    pub rate_limit: String,
    pub use_download_archive: bool,
    pub cookie_source: String,
    pub cookie_file_path: String,
    pub proxy_url: String,
    pub filename_template: String,
    pub sponsorblock_mode: String,
    pub sponsorblock_categories: Vec<String>,
    pub embed_chapters: bool,
    pub split_chapters: bool,
    pub embed_metadata: bool,
    pub embed_thumbnail: bool,
    pub embed_subtitles: bool,
    pub preferred_audio_lang: String,
    pub preferred_sub_langs: Vec<String>,
    pub clipboard_watcher: bool,
    pub notify_on_complete: bool,
    pub ai_provider: String,
    pub gemini_api_key: String,
    pub gemini_model: String,
    pub ollama_url: String,
    pub ollama_model: String,
}

impl Default for AppSettings {
    fn default() -> Self {
        let default_dl = directories::UserDirs::new()
            .and_then(|u| u.download_dir().map(|d| d.join("YouTube Swiss Knife")))
            .unwrap_or_else(|| std::path::PathBuf::from("downloads"))
            .to_string_lossy()
            .to_string();

        Self {
            theme: "obsidian".to_string(),
            ui_template: "standard".to_string(),
            language: "en".to_string(),
            pro_mode: false,
            default_download_dir: default_dl,
            default_preset: "1080p MP4".to_string(),
            default_export_format: "csv".to_string(),
            include_titles_on_export: true,
            max_concurrent_downloads: 2,
            concurrent_fragments: 4,
            retries: 5,
            rate_limit: String::new(),
            use_download_archive: true,
            cookie_source: "none".to_string(),
            cookie_file_path: String::new(),
            proxy_url: String::new(),
            filename_template: "%(title)s [%(id)s].%(ext)s".to_string(),
            sponsorblock_mode: "off".to_string(),
            sponsorblock_categories: vec!["sponsor".to_string()],
            embed_chapters: true,
            split_chapters: false,
            embed_metadata: true,
            embed_thumbnail: true,
            embed_subtitles: false,
            preferred_audio_lang: "default".to_string(),
            preferred_sub_langs: vec![
                "en".to_string(),
                "fr".to_string(),
                "ar".to_string(),
                "es".to_string(),
            ],
            clipboard_watcher: true,
            notify_on_complete: true,
            ai_provider: "none".to_string(),
            gemini_api_key: String::new(),
            gemini_model: "gemini-3.8-flash".to_string(),
            ollama_url: "http://localhost:11434".to_string(),
            ollama_model: "llama3.2".to_string(),
        }
    }
}
