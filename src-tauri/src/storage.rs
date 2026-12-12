use crate::models::{
    AiCacheEntry, AiSearchCacheEntry, AiThemesCacheEntry, AiUsageStats, AppSettings, Bookmark,
    DownloadJob,
};
use serde::{de::DeserializeOwned, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

#[derive(Clone)]
pub struct Storage {
    pub data_dir: PathBuf,
    pub bin_dir: PathBuf,
}

impl Storage {
    pub fn new() -> Self {
        let base = directories::ProjectDirs::from("com", "yodaarch", "YouTubeSwissKnife")
            .map(|p| p.data_local_dir().to_path_buf())
            .unwrap_or_else(|| PathBuf::from("data"));
        let data_dir = base.join("data");
        let bin_dir = base.join("bin");
        let _ = fs::create_dir_all(&data_dir);
        let _ = fs::create_dir_all(&bin_dir);
        Self { data_dir, bin_dir }
    }

    pub fn settings_path(&self) -> PathBuf {
        self.data_dir.join("settings.json")
    }

    pub fn bookmarks_path(&self) -> PathBuf {
        self.data_dir.join("bookmarks.json")
    }

    pub fn history_path(&self) -> PathBuf {
        self.data_dir.join("history.json")
    }

    pub fn archive_path(&self) -> PathBuf {
        self.data_dir.join("archive.txt")
    }

    pub fn ai_cache_path(&self) -> PathBuf {
        self.data_dir.join("ai_cache.json")
    }

    pub fn ai_usage_path(&self) -> PathBuf {
        self.data_dir.join("ai_usage.json")
    }

    pub fn ai_search_cache_path(&self) -> PathBuf {
        self.data_dir.join("ai_search_cache.json")
    }

    pub fn ai_theme_cache_path(&self) -> PathBuf {
        self.data_dir.join("ai_theme_cache.json")
    }

    fn read_json<T: DeserializeOwned + Default>(&self, path: &Path) -> T {
        fs::read_to_string(path)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_default()
    }

    fn write_json<T: Serialize>(&self, path: &Path, value: &T) -> Result<(), String> {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        let tmp = path.with_extension(format!("json.{}.tmp", uuid::Uuid::new_v4()));
        let text = serde_json::to_string_pretty(value).map_err(|e| e.to_string())?;
        fs::write(&tmp, text).map_err(|e| e.to_string())?;
        if let Err(err) = fs::rename(&tmp, path) {
            let _ = fs::remove_file(&tmp);
            return Err(err.to_string());
        }
        Ok(())
    }

    pub fn load_settings(&self) -> AppSettings {
        self.read_json(&self.settings_path())
    }

    pub fn save_settings(&self, settings: &AppSettings) -> Result<(), String> {
        self.write_json(&self.settings_path(), settings)
    }

    pub fn load_bookmarks(&self) -> Vec<Bookmark> {
        self.read_json(&self.bookmarks_path())
    }

    pub fn save_bookmarks(&self, bookmarks: &[Bookmark]) -> Result<(), String> {
        self.write_json(&self.bookmarks_path(), &bookmarks)
    }

    pub fn load_history(&self) -> Vec<DownloadJob> {
        self.read_json(&self.history_path())
    }

    pub fn save_history(&self, jobs: &[DownloadJob]) -> Result<(), String> {
        self.write_json(&self.history_path(), &jobs)
    }

    pub fn reset_archive(&self) -> Result<(), String> {
        fs::write(self.archive_path(), "").map_err(|e| e.to_string())
    }

    pub fn load_ai_cache(&self) -> Vec<AiCacheEntry> {
        self.read_json(&self.ai_cache_path())
    }

    pub fn save_ai_cache(&self, entries: &[AiCacheEntry]) -> Result<(), String> {
        self.write_json(&self.ai_cache_path(), &entries)
    }

    pub fn load_ai_usage(&self) -> AiUsageStats {
        self.read_json(&self.ai_usage_path())
    }

    pub fn save_ai_usage(&self, stats: &AiUsageStats) -> Result<(), String> {
        self.write_json(&self.ai_usage_path(), stats)
    }

    pub fn load_ai_search_cache(&self) -> Vec<AiSearchCacheEntry> {
        self.read_json(&self.ai_search_cache_path())
    }

    pub fn save_ai_search_cache(&self, entries: &[AiSearchCacheEntry]) -> Result<(), String> {
        self.write_json(&self.ai_search_cache_path(), &entries)
    }

    pub fn load_ai_theme_cache(&self) -> Vec<AiThemesCacheEntry> {
        self.read_json(&self.ai_theme_cache_path())
    }

    pub fn save_ai_theme_cache(&self, entries: &[AiThemesCacheEntry]) -> Result<(), String> {
        self.write_json(&self.ai_theme_cache_path(), &entries)
    }
}
