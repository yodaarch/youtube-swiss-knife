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
    #[serde(default)]
    pub description: Option<String>,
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
    pub ai_thinking_level: String,
    pub ai_max_output_tokens: u32,
    pub ai_max_transcript_chars: usize,
    pub ai_enable_cache: bool,
    pub ai_confirm_before_send: bool,
    pub ai_daily_request_limit: u32,
    pub ai_daily_token_limit: u64,
    pub ollama_url: String,
    pub ollama_model: String,
    pub onboarding_done: bool,
    pub window_effect: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCacheEntry {
    pub cache_key: String,
    pub video_key: String,
    pub title: String,
    pub style: String,
    pub provider: String,
    pub model: String,
    pub summary: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thought_tokens: u64,
    pub estimated_cost_usd: f64,
    pub raw_chars: usize,
    pub compacted_chars: usize,
    pub was_truncated: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct AiUsageStats {
    pub today_date: String,
    pub today_requests: u32,
    pub today_input_tokens: u64,
    pub today_output_tokens: u64,
    pub today_thought_tokens: u64,
    pub today_total_tokens: u64,
    pub today_estimated_cost_usd: f64,
    pub today_cache_hits: u32,
    pub total_requests: u64,
    pub total_tokens: u64,
    pub total_estimated_cost_usd: f64,
    pub total_cache_hits: u64,
    pub cooldown_until_epoch: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiUsageSummary {
    pub stats: AiUsageStats,
    pub cached_entries: usize,
    pub cooldown_remaining_secs: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSummaryResult {
    pub summary: String,
    pub cached: bool,
    pub provider: String,
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thought_tokens: u64,
    pub cached_input_tokens: u64,
    pub estimated_cost_usd: f64,
    pub raw_chars: usize,
    pub compacted_chars: usize,
    pub saved_percent: u8,
    pub was_truncated: bool,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiPreflight {
    pub status: String,
    pub provider: String,
    pub model: String,
    pub thinking_level: String,
    pub max_output_tokens: u32,
    pub raw_chars: usize,
    pub compacted_chars: usize,
    pub saved_percent: u8,
    pub was_truncated: bool,
    pub estimated_input_tokens: u64,
    pub estimated_cost_usd: f64,
    pub estimated_max_cost_usd: f64,
    pub today_requests: u32,
    pub daily_request_limit: u32,
    pub today_total_tokens: u64,
    pub daily_token_limit: u64,
    pub cached_result: Option<AiSummaryResult>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GeminiKeyTestResult {
    pub valid: bool,
    pub message: String,
    pub model_available: bool,
    pub available_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiVideoMatch {
    pub video_id: String,
    pub score: u8,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSearchResult {
    pub query: String,
    pub scope: String,
    pub matches: Vec<AiVideoMatch>,
    #[serde(default)]
    pub themes: Vec<AiTopicGroup>,
    pub evaluated_count: usize,
    pub cached: bool,
    pub provider: String,
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thought_tokens: u64,
    pub estimated_cost_usd: f64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiSearchCacheEntry {
    pub cache_key: String,
    pub result: AiSearchResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiTopicGroup {
    pub name: String,
    pub description: String,
    pub video_ids: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiThemesResult {
    pub themes: Vec<AiTopicGroup>,
    pub evaluated_count: usize,
    pub cached: bool,
    pub provider: String,
    pub model: String,
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub thought_tokens: u64,
    pub estimated_cost_usd: f64,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiThemesCacheEntry {
    pub cache_key: String,
    pub result: AiThemesResult,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AiCatalogPreflight {
    pub status: String,
    pub action: String,
    pub provider: String,
    pub model: String,
    pub thinking_level: String,
    pub evaluated_count: usize,
    pub total_count: usize,
    pub estimated_input_tokens: u64,
    pub estimated_cost_usd: f64,
    pub today_requests: u32,
    pub daily_request_limit: u32,
    pub today_total_tokens: u64,
    pub daily_token_limit: u64,
    pub cached_search: Option<AiSearchResult>,
    pub cached_themes: Option<AiThemesResult>,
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
            gemini_model: "gemini-3.5-flash-lite".to_string(),
            ai_thinking_level: "minimal".to_string(),
            ai_max_output_tokens: 1024,
            ai_max_transcript_chars: 24_000,
            ai_enable_cache: true,
            ai_confirm_before_send: true,
            ai_daily_request_limit: 20,
            ai_daily_token_limit: 150_000,
            ollama_url: "http://localhost:11434".to_string(),
            ollama_model: "llama3.2".to_string(),
            onboarding_done: false,
            window_effect: "none".to_string(),
        }
    }
}
