mod ai;
mod analytics;
mod models;
mod queue;
mod storage;
mod tools;
mod transcripts;
mod ytdlp;

use chrono::Utc;
use models::{
    AiCacheEntry, AiCatalogPreflight, AiPreflight, AiSearchCacheEntry, AiSearchResult,
    AiSummaryResult, AiThemesCacheEntry, AiThemesResult, AiUsageStats, AiUsageSummary,
    AnalyticsSummary, AppSettings, Bookmark, DownloadJob, FetchResponse, FormatInfo,
    GeminiKeyTestResult, ToolStatus, VideoItem,
};
use queue::DownloadManager;
use std::collections::{HashMap, HashSet};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use storage::Storage;
use tauri::{AppHandle, Emitter, State};
use transcripts::{
    IndexedDoc, TranscriptDoc, TranscriptIndex, TranscriptIndexEntry, TranscriptIndexProgress,
    TranscriptIndexReport, TranscriptSearchResponse, TranscriptSegment,
};
use tokio::sync::{Mutex, RwLock};

const MAX_AI_CACHE_ENTRIES: usize = 250;
const MAX_AI_SEARCH_CACHE_ENTRIES: usize = 100;
const MAX_AI_THEME_CACHE_ENTRIES: usize = 50;
const MAX_TRANSCRIPT_CACHE_ENTRIES: usize = 30;

struct InFlightGuard(Arc<AtomicBool>);
impl Drop for InFlightGuard {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

pub struct AppState {
    pub storage: Storage,
    pub settings: RwLock<AppSettings>,
    pub bookmarks: RwLock<Vec<Bookmark>>,
    pub downloads: DownloadManager,
    pub active_fetch_pid: Arc<Mutex<Option<u32>>>,
    pub ai_cache: RwLock<Vec<AiCacheEntry>>,
    pub ai_search_cache: RwLock<Vec<AiSearchCacheEntry>>,
    pub ai_theme_cache: RwLock<Vec<AiThemesCacheEntry>>,
    pub ai_usage: Mutex<AiUsageStats>,
    pub ai_in_flight: Arc<AtomicBool>,
    pub transcript_cache: Mutex<HashMap<String, String>>,
    pub transcript_index: TranscriptIndex,
    pub transcript_indexing: Arc<AtomicBool>,
    pub transcript_cancel: Arc<AtomicBool>,
}

#[tauri::command]
async fn get_initial_state(
    state: State<'_, AppState>,
) -> Result<(AppSettings, Vec<Bookmark>, Vec<DownloadJob>, ToolStatus), String> {
    let settings = state.settings.read().await.clone();
    let bookmarks = state.bookmarks.read().await.clone();
    let jobs = state.downloads.list_jobs().await;
    let status = tools::check_tools(&state.storage.bin_dir).await;
    Ok((settings, bookmarks, jobs, status))
}

#[tauri::command]
async fn save_settings(state: State<'_, AppState>, settings: AppSettings) -> Result<(), String> {
    state.storage.save_settings(&settings)?;
    state.downloads.resize(settings.max_concurrent_downloads).await;
    let mut guard = state.settings.write().await;
    *guard = settings;
    Ok(())
}

#[tauri::command]
async fn save_bookmarks(state: State<'_, AppState>, bookmarks: Vec<Bookmark>) -> Result<(), String> {
    state.storage.save_bookmarks(&bookmarks)?;
    let mut guard = state.bookmarks.write().await;
    *guard = bookmarks;
    Ok(())
}

#[tauri::command]
async fn check_tools_status(state: State<'_, AppState>) -> Result<ToolStatus, String> {
    Ok(tools::check_tools(&state.storage.bin_dir).await)
}

#[tauri::command]
async fn repair_tools(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<(String, ToolStatus), String> {
    let msg = tools::update_or_install_tools(&app, &state.storage.bin_dir).await?;
    let status = tools::check_tools(&state.storage.bin_dir).await;
    Ok((msg, status))
}

#[tauri::command]
async fn fetch_videos(
    app: AppHandle,
    state: State<'_, AppState>,
    url: String,
    limit: Option<usize>,
    deep: bool,
    content_tab: String,
) -> Result<FetchResponse, String> {
    let settings = state.settings.read().await.clone();
    ytdlp::fetch_videos(
        &app,
        &state.storage.bin_dir,
        &url,
        limit,
        deep,
        &content_tab,
        &settings,
        state.active_fetch_pid.clone(),
    )
    .await
}

#[tauri::command]
async fn stop_fetch(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(pid) = state.active_fetch_pid.lock().await.take() {
        ytdlp::kill_process_tree(pid);
    }
    Ok(())
}

#[tauri::command]
async fn import_url_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<FetchResponse, String> {
    let content = std::fs::read_to_string(&path).map_err(|e| e.to_string())?;
    let urls: Vec<String> = content
        .trim_start_matches('\u{feff}')
        .lines()
        .filter_map(ytdlp::extract_url_from_import_line)
        .collect();
    if urls.is_empty() {
        return Err("No URLs found in that file.".to_string());
    }
    if urls.len() > 100 {
        return Err("Import up to 100 URLs at a time.".to_string());
    }
    let settings = state.settings.read().await.clone();
    let mut all_items = Vec::new();
    let mut warnings = Vec::new();
    let mut last_channel = models::ChannelInfo::default();
    for u in urls {
        match ytdlp::fetch_videos(
            &app,
            &state.storage.bin_dir,
            &u,
            Some(25),
            false,
            "All",
            &settings,
            state.active_fetch_pid.clone(),
        )
        .await
        {
            Ok(resp) => {
                last_channel = resp.channel;
                warnings.extend(resp.warnings);
                for mut item in resp.items {
                    item.index = all_items.len() + 1;
                    all_items.push(item);
                }
            }
            Err(e) => warnings.push(format!("{u}: {e}")),
        }
    }
    Ok(FetchResponse {
        channel: last_channel,
        items: all_items,
        warnings,
    })
}

#[tauri::command]
async fn fetch_formats(state: State<'_, AppState>, url: String) -> Result<Vec<FormatInfo>, String> {
    let settings = state.settings.read().await.clone();
    ytdlp::fetch_formats(&state.storage.bin_dir, &url, &settings).await
}

#[tauri::command]
async fn enqueue_downloads(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    preset: String,
    format_id: Option<String>,
    clip_start: Option<f64>,
    clip_end: Option<f64>,
) -> Result<Vec<DownloadJob>, String> {
    let settings = state.settings.read().await.clone();
    Ok(state
        .downloads
        .enqueue(app, items, preset, format_id, clip_start, clip_end, settings)
        .await)
}

#[tauri::command]
async fn cancel_download(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<(), String> {
    state.downloads.cancel(&app, &job_id).await;
    Ok(())
}

#[tauri::command]
async fn cancel_all_downloads(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<usize, String> {
    Ok(state.downloads.cancel_all(&app).await)
}

#[tauri::command]
async fn retry_download(
    app: AppHandle,
    state: State<'_, AppState>,
    job_id: String,
) -> Result<DownloadJob, String> {
    let settings = state.settings.read().await.clone();
    state.downloads.retry(app, &job_id, settings).await
}

#[tauri::command]
async fn clear_history(app: AppHandle, state: State<'_, AppState>) -> Result<(), String> {
    state.downloads.clear_history(&app).await;
    Ok(())
}

#[tauri::command]
async fn compute_analytics(items: Vec<VideoItem>) -> Result<AnalyticsSummary, String> {
    Ok(analytics::summarize(&items))
}

#[tauri::command]
async fn save_transcript(
    state: State<'_, AppState>,
    url: String,
    destination: String,
    fmt: String,
) -> Result<String, String> {
    let settings = state.settings.read().await.clone();
    let text = ytdlp::fetch_transcript_text(&state.storage.bin_dir, &url, &fmt, &settings).await?;
    std::fs::write(&destination, text).map_err(|e| e.to_string())?;
    Ok(destination)
}

#[tauri::command]
async fn batch_transcripts(
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    folder: String,
    fmt: String,
) -> Result<(usize, usize), String> {
    let settings = state.settings.read().await.clone();
    let dir = PathBuf::from(&folder);
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut ok = 0usize;
    let mut fail = 0usize;
    for (i, item) in items.iter().enumerate() {
        let base = if item.video_id.is_empty() {
            format!("video_{}", i + 1)
        } else {
            item.video_id.clone()
        };
        match ytdlp::fetch_transcript_text(&state.storage.bin_dir, &item.url, &fmt, &settings).await {
            Ok(txt) => {
                if std::fs::write(dir.join(format!("{base}.{fmt}")), txt).is_ok() {
                    ok += 1;
                } else {
                    fail += 1;
                }
            }
            Err(_) => fail += 1,
        }
    }
    Ok((ok, fail))
}

#[tauri::command]
async fn export_comments(
    state: State<'_, AppState>,
    url: String,
    destination: String,
    max_comments: Option<usize>,
) -> Result<usize, String> {
    let settings = state.settings.read().await.clone();
    ytdlp::export_comments_file(
        &state.storage.bin_dir,
        &url,
        PathBuf::from(&destination).as_path(),
        max_comments.unwrap_or(1000),
        &settings,
    )
    .await
}

#[tauri::command]
async fn export_items(
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    destination: String,
    include_titles: Option<bool>,
) -> Result<(), String> {
    let settings = state.settings.read().await.clone();
    let use_titles = include_titles.unwrap_or(settings.include_titles_on_export);
    ytdlp::export_items_file(
        &items,
        PathBuf::from(&destination).as_path(),
        use_titles,
        &settings.default_export_format,
    )
}

#[tauri::command]
async fn save_thumbnail(
    video_id: String,
    fallback_url: Option<String>,
    destination: String,
) -> Result<(), String> {
    ytdlp::save_hd_thumbnail_file(
        &video_id,
        fallback_url.as_deref(),
        PathBuf::from(&destination).as_path(),
    )
    .await
}

async fn get_or_fetch_transcript(
    state: &AppState,
    url: &str,
    settings: &AppSettings,
) -> Result<String, String> {
    let langs_sig = if settings.preferred_sub_langs.is_empty() {
        "en,fr,ar,es".to_string()
    } else {
        settings.preferred_sub_langs.join(",")
    };
    let tkey = format!("{}::{}", ai::canonical_video_key(url), langs_sig);
    {
        let cache = state.transcript_cache.lock().await;
        if let Some(hit) = cache.get(&tkey) {
            return Ok(hit.clone());
        }
    }
    let transcript =
        ytdlp::fetch_transcript_text(&state.storage.bin_dir, url, "txt", settings).await?;
    {
        let mut cache = state.transcript_cache.lock().await;
        if cache.len() >= MAX_TRANSCRIPT_CACHE_ENTRIES {
            if let Some(oldest_key) = cache.keys().next().cloned() {
                cache.remove(&oldest_key);
            }
        }
        cache.insert(tkey, transcript.clone());
    }
    Ok(transcript)
}

fn cache_entry_to_result(entry: &AiCacheEntry) -> AiSummaryResult {
    let saved_percent = if entry.raw_chars > 0 && entry.compacted_chars < entry.raw_chars {
        (((entry.raw_chars - entry.compacted_chars) * 100) / entry.raw_chars).min(99) as u8
    } else {
        0
    };
    AiSummaryResult {
        summary: entry.summary.clone(),
        cached: true,
        provider: entry.provider.clone(),
        model: entry.model.clone(),
        input_tokens: entry.input_tokens,
        output_tokens: entry.output_tokens,
        thought_tokens: entry.thought_tokens,
        cached_input_tokens: 0,
        estimated_cost_usd: 0.0,
        raw_chars: entry.raw_chars,
        compacted_chars: entry.compacted_chars,
        saved_percent,
        was_truncated: entry.was_truncated,
        created_at: entry.created_at.clone(),
    }
}

async fn lookup_ai_cache(state: &AppState, cache_key: &str) -> Option<AiSummaryResult> {
    let hit = {
        let cache = state.ai_cache.read().await;
        cache.iter().find(|e| e.cache_key == cache_key).cloned()
    }?;
    {
        let mut usage = state.ai_usage.lock().await;
        ai::normalize_usage_day(&mut usage);
        usage.today_cache_hits = usage.today_cache_hits.saturating_add(1);
        usage.total_cache_hits = usage.total_cache_hits.saturating_add(1);
        let _ = state.storage.save_ai_usage(&usage);
    }
    Some(cache_entry_to_result(&hit))
}

#[tauri::command]
async fn prepare_ai_summary(
    state: State<'_, AppState>,
    url: String,
    style: String,
    force_refresh: Option<bool>,
) -> Result<AiPreflight, String> {
    let settings = state.settings.read().await.clone();
    let provider = settings.ai_provider.trim().to_lowercase();
    if provider != "gemini" && provider != "ollama" {
        return Err("Choose Gemini or Ollama in Settings → AI Summary first.".to_string());
    }

    let video_key = ai::canonical_video_key(&url);
    let cache_key = ai::make_cache_key(&video_key, &style);
    let force = force_refresh.unwrap_or(false);

    let model = if provider == "gemini" {
        ai::resolved_gemini_model(&settings)
    } else if settings.ollama_model.trim().is_empty() {
        "llama3.2".to_string()
    } else {
        settings.ollama_model.trim().to_string()
    };
    let thinking = ai::resolved_thinking_level(&settings);
    let max_output = ai::resolved_max_output_tokens(&settings);

    if !force && settings.ai_enable_cache {
        if let Some(cached) = lookup_ai_cache(&state, &cache_key).await {
            let usage = state.ai_usage.lock().await.clone();
            return Ok(AiPreflight {
                status: "cached".to_string(),
                provider: cached.provider.clone(),
                model: cached.model.clone(),
                thinking_level: thinking,
                max_output_tokens: max_output,
                raw_chars: cached.raw_chars,
                compacted_chars: cached.compacted_chars,
                saved_percent: cached.saved_percent,
                was_truncated: cached.was_truncated,
                estimated_input_tokens: 0,
                estimated_cost_usd: 0.0,
                estimated_max_cost_usd: 0.0,
                today_requests: usage.today_requests,
                daily_request_limit: settings.ai_daily_request_limit,
                today_total_tokens: usage.today_total_tokens,
                daily_token_limit: settings.ai_daily_token_limit,
                cached_result: Some(cached),
            });
        }
    }

    let transcript = get_or_fetch_transcript(&state, &url, &settings).await?;
    let compacted =
        ai::compact_transcript_for_ai(&transcript, ai::resolved_max_transcript_chars(&settings))?;

    let usage_snapshot = {
        let mut usage = state.ai_usage.lock().await;
        ai::normalize_usage_day(&mut usage);
        if provider == "gemini" {
            ai::check_gemini_guards(&settings, &usage, compacted.estimated_input_tokens)?;
        }
        usage.clone()
    };

    let typical_out = (max_output as u64).min(450);
    let est_cost = ai::estimate_cost_usd(
        &provider,
        &model,
        compacted.estimated_input_tokens,
        typical_out,
        0,
    );
    let est_max_cost = ai::estimate_cost_usd(
        &provider,
        &model,
        compacted.estimated_input_tokens,
        max_output as u64,
        0,
    );

    let status = if provider == "gemini" && settings.ai_confirm_before_send {
        "confirm".to_string()
    } else {
        "ready".to_string()
    };

    Ok(AiPreflight {
        status,
        provider,
        model,
        thinking_level: thinking,
        max_output_tokens: max_output,
        raw_chars: compacted.raw_chars,
        compacted_chars: compacted.compacted_chars,
        saved_percent: compacted.saved_percent,
        was_truncated: compacted.was_truncated,
        estimated_input_tokens: compacted.estimated_input_tokens,
        estimated_cost_usd: est_cost,
        estimated_max_cost_usd: est_max_cost,
        today_requests: usage_snapshot.today_requests,
        daily_request_limit: settings.ai_daily_request_limit,
        today_total_tokens: usage_snapshot.today_total_tokens,
        daily_token_limit: settings.ai_daily_token_limit,
        cached_result: None,
    })
}

#[tauri::command]
async fn summarize_video(
    state: State<'_, AppState>,
    url: String,
    style: String,
    title: Option<String>,
    force_refresh: Option<bool>,
) -> Result<AiSummaryResult, String> {
    let settings = state.settings.read().await.clone();
    let video_key = ai::canonical_video_key(&url);
    let cache_key = ai::make_cache_key(&video_key, &style);
    let force = force_refresh.unwrap_or(false);

    if !force && settings.ai_enable_cache {
        if let Some(cached) = lookup_ai_cache(&state, &cache_key).await {
            return Ok(cached);
        }
    }

    if state
        .ai_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(
            "An AI summary request is already running — wait for it to finish to avoid duplicate API calls."
                .to_string(),
        );
    }
    let _guard = InFlightGuard(state.ai_in_flight.clone());

    let transcript = get_or_fetch_transcript(&state, &url, &settings).await?;
    let compacted =
        ai::compact_transcript_for_ai(&transcript, ai::resolved_max_transcript_chars(&settings))?;

    if settings.ai_provider.eq_ignore_ascii_case("gemini") {
        let mut usage = state.ai_usage.lock().await;
        ai::normalize_usage_day(&mut usage);
        ai::check_gemini_guards(&settings, &usage, compacted.estimated_input_tokens)?;
    }

    match ai::summarize_compacted(&compacted, &settings, &style).await {
        Ok(result) => {
            if result.provider.eq_ignore_ascii_case("gemini") {
                record_gemini_usage(
                    &state,
                    result.input_tokens,
                    result.output_tokens,
                    result.thought_tokens,
                    result.estimated_cost_usd,
                )
                .await;
            }

            if settings.ai_enable_cache {
                let entry = AiCacheEntry {
                    cache_key: cache_key.clone(),
                    video_key,
                    title: title.unwrap_or_default(),
                    style: style.clone(),
                    provider: result.provider.clone(),
                    model: result.model.clone(),
                    summary: result.summary.clone(),
                    input_tokens: result.input_tokens,
                    output_tokens: result.output_tokens,
                    thought_tokens: result.thought_tokens,
                    estimated_cost_usd: result.estimated_cost_usd,
                    raw_chars: result.raw_chars,
                    compacted_chars: result.compacted_chars,
                    was_truncated: result.was_truncated,
                    created_at: result.created_at.clone(),
                };
                let mut cache = state.ai_cache.write().await;
                cache.retain(|e| e.cache_key != cache_key);
                cache.insert(0, entry);
                if cache.len() > MAX_AI_CACHE_ENTRIES {
                    cache.truncate(MAX_AI_CACHE_ENTRIES);
                }
                let _ = state.storage.save_ai_cache(&cache);
            }

            Ok(result)
        }
        Err(err) => {
            if let Some(cd_secs) = err.rate_limit_cooldown_secs {
                record_rate_limit_cooldown(&state, cd_secs).await;
            }
            Err(err.message)
        }
    }
}

async fn record_gemini_usage(
    state: &AppState,
    input_tokens: u64,
    output_tokens: u64,
    thought_tokens: u64,
    estimated_cost_usd: f64,
) {
    let mut usage = state.ai_usage.lock().await;
    ai::normalize_usage_day(&mut usage);
    let billable = input_tokens
        .saturating_add(output_tokens)
        .saturating_add(thought_tokens);
    usage.today_requests = usage.today_requests.saturating_add(1);
    usage.today_input_tokens = usage.today_input_tokens.saturating_add(input_tokens);
    usage.today_output_tokens = usage.today_output_tokens.saturating_add(output_tokens);
    usage.today_thought_tokens = usage.today_thought_tokens.saturating_add(thought_tokens);
    usage.today_total_tokens = usage.today_total_tokens.saturating_add(billable);
    usage.today_estimated_cost_usd += estimated_cost_usd;
    usage.total_requests = usage.total_requests.saturating_add(1);
    usage.total_tokens = usage.total_tokens.saturating_add(billable);
    usage.total_estimated_cost_usd += estimated_cost_usd;
    usage.cooldown_until_epoch = Some(Utc::now().timestamp() + ai::MIN_CALL_GAP_SECS);
    let _ = state.storage.save_ai_usage(&usage);
}

async fn record_cache_hit(state: &AppState) {
    let mut usage = state.ai_usage.lock().await;
    ai::normalize_usage_day(&mut usage);
    usage.today_cache_hits = usage.today_cache_hits.saturating_add(1);
    usage.total_cache_hits = usage.total_cache_hits.saturating_add(1);
    let _ = state.storage.save_ai_usage(&usage);
}

async fn record_rate_limit_cooldown(state: &AppState, cd_secs: i64) {
    let mut usage = state.ai_usage.lock().await;
    ai::normalize_usage_day(&mut usage);
    usage.cooldown_until_epoch = Some(Utc::now().timestamp() + cd_secs);
    let _ = state.storage.save_ai_usage(&usage);
}

async fn total_cached_entries(state: &AppState) -> usize {
    let a = state.ai_cache.read().await.len();
    let b = state.ai_search_cache.read().await.len();
    let c = state.ai_theme_cache.read().await.len();
    a + b + c
}

fn resolved_provider_and_model(settings: &AppSettings) -> (String, String) {
    let prov = settings.ai_provider.trim().to_lowercase();
    if prov == "gemini" {
        ("gemini".to_string(), ai::resolved_gemini_model(settings))
    } else if prov == "ollama" {
        let m = if settings.ollama_model.trim().is_empty() {
            "llama3.2".to_string()
        } else {
            settings.ollama_model.trim().to_string()
        };
        ("ollama".to_string(), m)
    } else {
        ("local".to_string(), "local-matcher".to_string())
    }
}

#[tauri::command]
async fn fetch_youtube_candidates(
    app: AppHandle,
    state: State<'_, AppState>,
    query: String,
    limit: Option<usize>,
    expand_with_ai: Option<bool>,
) -> Result<FetchResponse, String> {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("Enter a theme or topic to search YouTube.".to_string());
    }
    let total_limit = limit.unwrap_or(30).clamp(10, 60);
    let settings = state.settings.read().await.clone();
    let (provider, _) = resolved_provider_and_model(&settings);

    let mut search_queries = Vec::new();
    let mut warnings = Vec::new();

    if expand_with_ai.unwrap_or(false) && (provider == "gemini" || provider == "ollama") {
        let can_expand = if provider == "gemini" {
            let mut usage = state.ai_usage.lock().await;
            ai::normalize_usage_day(&mut usage);
            ai::check_gemini_guards(&settings, &usage, 120).is_ok()
        } else {
            true
        };
        if can_expand
            && state
                .ai_in_flight
                .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
                .is_ok()
        {
            let _guard = InFlightGuard(state.ai_in_flight.clone());
            match ai::ai_expand_youtube_queries(trimmed, &settings).await {
                Ok((qs, in_t, out_t, th_t, cost)) => {
                    if provider == "gemini" {
                        record_gemini_usage(&state, in_t, out_t, th_t, cost).await;
                    }
                    search_queries = qs;
                }
                Err(e) => {
                    if let Some(cd) = e.rate_limit_cooldown_secs {
                        record_rate_limit_cooldown(&state, cd).await;
                    }
                    warnings.push(format!("Query expansion skipped: {}", e.message));
                }
            }
        }
    }

    if search_queries.is_empty() {
        let clean = ai::derive_youtube_search_query(trimmed);
        search_queries.push(if clean.is_empty() {
            trimmed.to_string()
        } else {
            clean
        });
    }

    let per_q = ((total_limit + search_queries.len() - 1) / search_queries.len()).clamp(8, 60);
    let mut seen_ids = HashSet::new();
    let mut all_items = Vec::new();

    for q in &search_queries {
        match ytdlp::fetch_videos(
            &app,
            &state.storage.bin_dir,
            &format!("ytsearch{per_q}:{q}"),
            Some(per_q),
            false,
            "All",
            &settings,
            state.active_fetch_pid.clone(),
        )
        .await
        {
            Ok(resp) => {
                warnings.extend(resp.warnings);
                for mut item in resp.items {
                    if item.video_id.is_empty() || !seen_ids.insert(item.video_id.clone()) {
                        continue;
                    }
                    item.index = all_items.len() + 1;
                    all_items.push(item);
                    if all_items.len() >= total_limit {
                        break;
                    }
                }
            }
            Err(e) => warnings.push(format!("{q}: {e}")),
        }
        if all_items.len() >= total_limit {
            break;
        }
    }

    Ok(FetchResponse {
        channel: models::ChannelInfo {
            name: format!("YouTube Search: {}", search_queries.join(" · ")),
            url: String::new(),
            subscribers: None,
            description: String::new(),
            source_kind: "search".to_string(),
        },
        items: all_items,
        warnings,
    })
}

#[tauri::command]
async fn fetch_bookmark_candidates(
    app: AppHandle,
    state: State<'_, AppState>,
    per_bookmark_limit: Option<usize>,
) -> Result<FetchResponse, String> {
    let bookmarks = state.bookmarks.read().await.clone();
    if bookmarks.is_empty() {
        return Err("Save at least one channel or playlist bookmark first.".to_string());
    }
    let per_bm = per_bookmark_limit.unwrap_or(15).clamp(5, 30);
    let settings = state.settings.read().await.clone();
    let mut seen_ids = HashSet::new();
    let mut all_items = Vec::new();
    let mut warnings = Vec::new();

    for bm in bookmarks.iter().take(10) {
        match ytdlp::fetch_videos(
            &app,
            &state.storage.bin_dir,
            &bm.url,
            Some(per_bm),
            false,
            "All",
            &settings,
            state.active_fetch_pid.clone(),
        )
        .await
        {
            Ok(resp) => {
                warnings.extend(resp.warnings);
                for mut item in resp.items {
                    if item.video_id.is_empty() || !seen_ids.insert(item.video_id.clone()) {
                        continue;
                    }
                    item.index = all_items.len() + 1;
                    all_items.push(item);
                }
            }
            Err(e) => warnings.push(format!("{}: {e}", bm.name)),
        }
    }

    Ok(FetchResponse {
        channel: models::ChannelInfo {
            name: format!("Saved Bookmarks ({} sources)", bookmarks.len().min(10)),
            url: String::new(),
            subscribers: None,
            description: String::new(),
            source_kind: "bookmarks".to_string(),
        },
        items: all_items,
        warnings,
    })
}

#[tauri::command]
async fn prepare_ai_catalog_search(
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    query: String,
    scope: String,
    force_refresh: Option<bool>,
    use_local_mode: Option<bool>,
) -> Result<AiCatalogPreflight, String> {
    if items.is_empty() {
        return Err("Load videos first before searching by theme.".to_string());
    }
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("Enter a theme, subject, or criteria to search for.".to_string());
    }
    let settings = state.settings.read().await.clone();
    let (provider, model) = resolved_provider_and_model(&settings);
    let thinking = ai::resolved_thinking_level(&settings);
    let force = force_refresh.unwrap_or(false);

    if use_local_mode.unwrap_or(false) {
        let local = ai::local_smart_search(&items, trimmed, &scope);
        let usage = state.ai_usage.lock().await.clone();
        return Ok(AiCatalogPreflight {
            status: "cached".to_string(),
            action: "search".to_string(),
            provider: "local".to_string(),
            model: "local-matcher".to_string(),
            thinking_level: thinking,
            evaluated_count: local.evaluated_count,
            total_count: items.len(),
            estimated_input_tokens: 0,
            estimated_cost_usd: 0.0,
            today_requests: usage.today_requests,
            daily_request_limit: settings.ai_daily_request_limit,
            today_total_tokens: usage.today_total_tokens,
            daily_token_limit: settings.ai_daily_token_limit,
            cached_search: Some(local),
            cached_themes: None,
        });
    }

    if provider == "local" {
        return Err(
            "AI Semantic mode is off — choose Gemini or Ollama in Settings → AI Summary (or switch to Fast Local mode)."
                .to_string(),
        );
    }

    let fp = ai::catalog_fingerprint(&items);
    let cache_key = ai::make_search_cache_key(&fp, trimmed, &provider, &model);
    if !force && settings.ai_enable_cache {
        let hit = {
            let cache = state.ai_search_cache.read().await;
            cache.iter().find(|e| e.cache_key == cache_key).cloned()
        };
        if let Some(entry) = hit {
            record_cache_hit(&state).await;
            let mut res = entry.result;
            res.cached = true;
            res.estimated_cost_usd = 0.0;
            res.scope = scope;
            let usage = state.ai_usage.lock().await.clone();
            return Ok(AiCatalogPreflight {
                status: "cached".to_string(),
                action: "search".to_string(),
                provider: res.provider.clone(),
                model: res.model.clone(),
                thinking_level: thinking,
                evaluated_count: res.evaluated_count,
                total_count: items.len(),
                estimated_input_tokens: 0,
                estimated_cost_usd: 0.0,
                today_requests: usage.today_requests,
                daily_request_limit: settings.ai_daily_request_limit,
                today_total_tokens: usage.today_total_tokens,
                daily_token_limit: settings.ai_daily_token_limit,
                cached_search: Some(res),
                cached_themes: None,
            });
        }
    }

    let (_, evaluated, est_in) = ai::build_catalog_search_prompt(&items, trimmed);
    let usage_snapshot = {
        let mut usage = state.ai_usage.lock().await;
        ai::normalize_usage_day(&mut usage);
        if provider == "gemini" {
            ai::check_gemini_guards(&settings, &usage, est_in)?;
        }
        usage.clone()
    };
    let est_cost = ai::estimate_cost_usd(&provider, &model, est_in, 350, 0);
    let status = if provider == "gemini" && settings.ai_confirm_before_send {
        "confirm".to_string()
    } else {
        "ready".to_string()
    };

    Ok(AiCatalogPreflight {
        status,
        action: "search".to_string(),
        provider,
        model,
        thinking_level: thinking,
        evaluated_count: evaluated,
        total_count: items.len(),
        estimated_input_tokens: est_in,
        estimated_cost_usd: est_cost,
        today_requests: usage_snapshot.today_requests,
        daily_request_limit: settings.ai_daily_request_limit,
        today_total_tokens: usage_snapshot.today_total_tokens,
        daily_token_limit: settings.ai_daily_token_limit,
        cached_search: None,
        cached_themes: None,
    })
}

#[tauri::command]
async fn run_ai_catalog_search(
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    query: String,
    scope: String,
    force_refresh: Option<bool>,
    use_local_mode: Option<bool>,
) -> Result<AiSearchResult, String> {
    let settings = state.settings.read().await.clone();
    let (provider, model) = resolved_provider_and_model(&settings);
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return Err("Enter a theme, subject, or criteria to search for.".to_string());
    }
    if use_local_mode.unwrap_or(false) {
        return Ok(ai::local_smart_search(&items, trimmed, &scope));
    }
    if provider == "local" {
        return Err(
            "AI Semantic mode is off — choose Gemini or Ollama in Settings → AI Summary (or switch to Fast Local mode)."
                .to_string(),
        );
    }

    let fp = ai::catalog_fingerprint(&items);
    let cache_key = ai::make_search_cache_key(&fp, trimmed, &provider, &model);
    let force = force_refresh.unwrap_or(false);
    if !force && settings.ai_enable_cache {
        let hit = {
            let cache = state.ai_search_cache.read().await;
            cache.iter().find(|e| e.cache_key == cache_key).cloned()
        };
        if let Some(entry) = hit {
            record_cache_hit(&state).await;
            let mut res = entry.result;
            res.cached = true;
            res.estimated_cost_usd = 0.0;
            res.scope = scope;
            return Ok(res);
        }
    }

    if state
        .ai_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(
            "An AI request is already running — wait for it to finish to avoid duplicate API calls."
                .to_string(),
        );
    }
    let _guard = InFlightGuard(state.ai_in_flight.clone());

    let (_, _, est_in) = ai::build_catalog_search_prompt(&items, trimmed);
    if provider == "gemini" {
        let mut usage = state.ai_usage.lock().await;
        ai::normalize_usage_day(&mut usage);
        ai::check_gemini_guards(&settings, &usage, est_in)?;
    }

    match ai::ai_catalog_search(&items, trimmed, &scope, &settings).await {
        Ok(result) => {
            if result.provider.eq_ignore_ascii_case("gemini") {
                record_gemini_usage(
                    &state,
                    result.input_tokens,
                    result.output_tokens,
                    result.thought_tokens,
                    result.estimated_cost_usd,
                )
                .await;
            }
            if settings.ai_enable_cache {
                let mut cache = state.ai_search_cache.write().await;
                cache.retain(|e| e.cache_key != cache_key);
                cache.insert(
                    0,
                    AiSearchCacheEntry {
                        cache_key,
                        result: result.clone(),
                    },
                );
                if cache.len() > MAX_AI_SEARCH_CACHE_ENTRIES {
                    cache.truncate(MAX_AI_SEARCH_CACHE_ENTRIES);
                }
                let _ = state.storage.save_ai_search_cache(&cache);
            }
            Ok(result)
        }
        Err(err) => {
            if let Some(cd) = err.rate_limit_cooldown_secs {
                record_rate_limit_cooldown(&state, cd).await;
            }
            Err(err.message)
        }
    }
}

#[tauri::command]
async fn prepare_ai_themes(
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    force_refresh: Option<bool>,
    use_local_mode: Option<bool>,
) -> Result<AiCatalogPreflight, String> {
    if items.len() < 2 {
        return Err("Load at least 2 videos to discover themes.".to_string());
    }
    let settings = state.settings.read().await.clone();
    let (provider, model) = resolved_provider_and_model(&settings);
    let thinking = ai::resolved_thinking_level(&settings);
    let force = force_refresh.unwrap_or(false);

    if use_local_mode.unwrap_or(false) {
        let local = ai::local_discover_themes(&items);
        let usage = state.ai_usage.lock().await.clone();
        return Ok(AiCatalogPreflight {
            status: "cached".to_string(),
            action: "themes".to_string(),
            provider: "local".to_string(),
            model: "local-keywords".to_string(),
            thinking_level: thinking,
            evaluated_count: local.evaluated_count,
            total_count: items.len(),
            estimated_input_tokens: 0,
            estimated_cost_usd: 0.0,
            today_requests: usage.today_requests,
            daily_request_limit: settings.ai_daily_request_limit,
            today_total_tokens: usage.today_total_tokens,
            daily_token_limit: settings.ai_daily_token_limit,
            cached_search: None,
            cached_themes: Some(local),
        });
    }

    if provider == "local" {
        return Err(
            "AI Semantic mode is off — choose Gemini or Ollama in Settings → AI & Quota (or switch to Fast Local mode)."
                .to_string(),
        );
    }

    let fp = ai::catalog_fingerprint(&items);
    let cache_key = ai::make_theme_cache_key(&fp, &provider, &model);
    if !force && settings.ai_enable_cache {
        let hit = {
            let cache = state.ai_theme_cache.read().await;
            cache.iter().find(|e| e.cache_key == cache_key).cloned()
        };
        if let Some(entry) = hit {
            record_cache_hit(&state).await;
            let mut res = entry.result;
            res.cached = true;
            res.estimated_cost_usd = 0.0;
            let usage = state.ai_usage.lock().await.clone();
            return Ok(AiCatalogPreflight {
                status: "cached".to_string(),
                action: "themes".to_string(),
                provider: res.provider.clone(),
                model: res.model.clone(),
                thinking_level: thinking,
                evaluated_count: res.evaluated_count,
                total_count: items.len(),
                estimated_input_tokens: 0,
                estimated_cost_usd: 0.0,
                today_requests: usage.today_requests,
                daily_request_limit: settings.ai_daily_request_limit,
                today_total_tokens: usage.today_total_tokens,
                daily_token_limit: settings.ai_daily_token_limit,
                cached_search: None,
                cached_themes: Some(res),
            });
        }
    }

    let (_, evaluated, est_in) = ai::build_catalog_themes_prompt(&items);
    let usage_snapshot = {
        let mut usage = state.ai_usage.lock().await;
        ai::normalize_usage_day(&mut usage);
        if provider == "gemini" {
            ai::check_gemini_guards(&settings, &usage, est_in)?;
        }
        usage.clone()
    };
    let est_cost = ai::estimate_cost_usd(&provider, &model, est_in, 350, 0);
    let status = if provider == "gemini" && settings.ai_confirm_before_send {
        "confirm".to_string()
    } else {
        "ready".to_string()
    };

    Ok(AiCatalogPreflight {
        status,
        action: "themes".to_string(),
        provider,
        model,
        thinking_level: thinking,
        evaluated_count: evaluated,
        total_count: items.len(),
        estimated_input_tokens: est_in,
        estimated_cost_usd: est_cost,
        today_requests: usage_snapshot.today_requests,
        daily_request_limit: settings.ai_daily_request_limit,
        today_total_tokens: usage_snapshot.today_total_tokens,
        daily_token_limit: settings.ai_daily_token_limit,
        cached_search: None,
        cached_themes: None,
    })
}

#[tauri::command]
async fn discover_ai_themes(
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    force_refresh: Option<bool>,
    use_local_mode: Option<bool>,
) -> Result<AiThemesResult, String> {
    let settings = state.settings.read().await.clone();
    let (provider, model) = resolved_provider_and_model(&settings);
    if use_local_mode.unwrap_or(false) {
        return Ok(ai::local_discover_themes(&items));
    }
    if provider == "local" {
        return Err(
            "AI Semantic mode is off — choose Gemini or Ollama in Settings → AI & Quota (or switch to Fast Local mode)."
                .to_string(),
        );
    }

    let fp = ai::catalog_fingerprint(&items);
    let cache_key = ai::make_theme_cache_key(&fp, &provider, &model);
    let force = force_refresh.unwrap_or(false);
    if !force && settings.ai_enable_cache {
        let hit = {
            let cache = state.ai_theme_cache.read().await;
            cache.iter().find(|e| e.cache_key == cache_key).cloned()
        };
        if let Some(entry) = hit {
            record_cache_hit(&state).await;
            let mut res = entry.result;
            res.cached = true;
            res.estimated_cost_usd = 0.0;
            return Ok(res);
        }
    }

    if state
        .ai_in_flight
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err(
            "An AI request is already running — wait for it to finish to avoid duplicate API calls."
                .to_string(),
        );
    }
    let _guard = InFlightGuard(state.ai_in_flight.clone());

    let (_, _, est_in) = ai::build_catalog_themes_prompt(&items);
    if provider == "gemini" {
        let mut usage = state.ai_usage.lock().await;
        ai::normalize_usage_day(&mut usage);
        ai::check_gemini_guards(&settings, &usage, est_in)?;
    }

    match ai::ai_discover_themes(&items, &settings).await {
        Ok(result) => {
            if result.provider.eq_ignore_ascii_case("gemini") {
                record_gemini_usage(
                    &state,
                    result.input_tokens,
                    result.output_tokens,
                    result.thought_tokens,
                    result.estimated_cost_usd,
                )
                .await;
            }
            if settings.ai_enable_cache {
                let mut cache = state.ai_theme_cache.write().await;
                cache.retain(|e| e.cache_key != cache_key);
                cache.insert(
                    0,
                    AiThemesCacheEntry {
                        cache_key,
                        result: result.clone(),
                    },
                );
                if cache.len() > MAX_AI_THEME_CACHE_ENTRIES {
                    cache.truncate(MAX_AI_THEME_CACHE_ENTRIES);
                }
                let _ = state.storage.save_ai_theme_cache(&cache);
            }
            Ok(result)
        }
        Err(err) => {
            if let Some(cd) = err.rate_limit_cooldown_secs {
                record_rate_limit_cooldown(&state, cd).await;
            }
            Err(err.message)
        }
    }
}

#[tauri::command]
async fn get_ai_usage(state: State<'_, AppState>) -> Result<AiUsageSummary, String> {
    let mut usage = state.ai_usage.lock().await;
    ai::normalize_usage_day(&mut usage);
    let cooldown_remaining_secs = ai::cooldown_remaining_secs(&usage);
    let cached_entries = total_cached_entries(&state).await;
    Ok(AiUsageSummary {
        stats: usage.clone(),
        cached_entries,
        cooldown_remaining_secs,
    })
}

#[tauri::command]
async fn clear_ai_cache(state: State<'_, AppState>) -> Result<usize, String> {
    let n1 = {
        let mut cache = state.ai_cache.write().await;
        let n = cache.len();
        cache.clear();
        state.storage.save_ai_cache(&cache)?;
        n
    };
    let n2 = {
        let mut cache = state.ai_search_cache.write().await;
        let n = cache.len();
        cache.clear();
        state.storage.save_ai_search_cache(&cache)?;
        n
    };
    let n3 = {
        let mut cache = state.ai_theme_cache.write().await;
        let n = cache.len();
        cache.clear();
        state.storage.save_ai_theme_cache(&cache)?;
        n
    };
    state.transcript_cache.lock().await.clear();
    Ok(n1 + n2 + n3)
}

#[tauri::command]
async fn reset_ai_usage_today(state: State<'_, AppState>) -> Result<AiUsageSummary, String> {
    let stats = {
        let mut usage = state.ai_usage.lock().await;
        usage.today_date = ai::today_date_key();
        usage.today_requests = 0;
        usage.today_input_tokens = 0;
        usage.today_output_tokens = 0;
        usage.today_thought_tokens = 0;
        usage.today_total_tokens = 0;
        usage.today_estimated_cost_usd = 0.0;
        usage.today_cache_hits = 0;
        usage.cooldown_until_epoch = None;
        state.storage.save_ai_usage(&usage)?;
        usage.clone()
    };
    let cached_entries = total_cached_entries(&state).await;
    Ok(AiUsageSummary {
        stats,
        cached_entries,
        cooldown_remaining_secs: 0,
    })
}

#[tauri::command]
async fn test_gemini_key(api_key: String, model: String) -> Result<GeminiKeyTestResult, String> {
    ai::test_gemini_key(&api_key, &model).await
}

#[tauri::command]
async fn write_text_file(path: String, content: String) -> Result<(), String> {
    std::fs::write(&path, content).map_err(|e| e.to_string())
}

#[tauri::command]
async fn open_path(path: String, reveal: bool) -> Result<(), String> {
    let target = PathBuf::from(&path);
    #[cfg(windows)]
    {
        if reveal && target.is_file() {
            let mut cmd = std::process::Command::new("explorer.exe");
            cmd.arg(format!("/select,{}", target.to_string_lossy()));
            let _ = cmd.spawn();
            return Ok(());
        }
        let open_target = if target.is_file() || target.is_dir() {
            target
        } else {
            target.parent().map(|p| p.to_path_buf()).unwrap_or(target)
        };
        let mut cmd = std::process::Command::new("explorer.exe");
        cmd.arg(open_target);
        let _ = cmd.spawn();
    }
    #[cfg(target_os = "linux")]
    {
        let open_target = if reveal && target.is_file() {
            target.parent().map(|p| p.to_path_buf()).unwrap_or(target)
        } else if target.is_file() || target.is_dir() {
            target
        } else {
            target.parent().map(|p| p.to_path_buf()).unwrap_or(target)
        };
        let _ = std::process::Command::new("xdg-open").arg(open_target).spawn();
    }
    #[cfg(target_os = "macos")]
    {
        let mut cmd = std::process::Command::new("open");
        if reveal && target.is_file() {
            cmd.arg("-R").arg(&target);
        } else {
            cmd.arg(&target);
        }
        let _ = cmd.spawn();
    }
    Ok(())
}

#[tauri::command]
async fn open_archive_file(state: State<'_, AppState>) -> Result<(), String> {
    let path = state.storage.archive_path();
    if !path.exists() {
        let _ = std::fs::write(&path, "");
    }
    open_path(path.to_string_lossy().to_string(), false).await
}

#[tauri::command]
async fn reset_archive_file(state: State<'_, AppState>) -> Result<(), String> {
    state.storage.reset_archive()
}

// ===================== Library =====================

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PathStat {
    path: String,
    exists: bool,
    size: u64,
}

#[tauri::command]
async fn stat_paths(paths: Vec<String>) -> Result<Vec<PathStat>, String> {
    Ok(paths
        .into_iter()
        .map(|p| {
            let md = std::fs::metadata(&p).ok().filter(|m| m.is_file());
            PathStat {
                exists: md.is_some(),
                size: md.map(|m| m.len()).unwrap_or(0),
                path: p,
            }
        })
        .collect())
}

#[tauri::command]
async fn remove_history_jobs(
    state: State<'_, AppState>,
    job_ids: Vec<String>,
    delete_files: bool,
) -> Result<(usize, usize), String> {
    state.downloads.remove_jobs(&job_ids, delete_files).await
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct WindowAppearanceResult {
    theme_mode: String,
    effect: String,
}

#[tauri::command]
async fn set_window_appearance(
    window: tauri::WebviewWindow,
    theme_mode: String,
    effect: String,
) -> Result<WindowAppearanceResult, String> {
    let target_theme = match theme_mode.as_str() {
        "light" => Some(tauri::Theme::Light),
        "dark" => Some(tauri::Theme::Dark),
        _ => None,
    };
    let _ = window.set_theme(target_theme);

    let is_dark = match theme_mode.as_str() {
        "light" => false,
        "dark" => true,
        _ => match window.theme() {
            Ok(tauri::Theme::Light) => false,
            _ => true,
        },
    };

    let _ = window.set_effects(None);

    let normalized_effect = match effect.as_str() {
        "mica" | "acrylic" | "tabbed" => effect.as_str(),
        _ => "none",
    };

    let mut applied_effect = "none";
    if normalized_effect != "none" {
        use tauri::window::{Color, Effect, EffectsBuilder};
        let cfg = match normalized_effect {
            "mica" => EffectsBuilder::new()
                .effect(if is_dark { Effect::MicaDark } else { Effect::MicaLight })
                .build(),
            "tabbed" => EffectsBuilder::new()
                .effect(if is_dark { Effect::TabbedDark } else { Effect::TabbedLight })
                .build(),
            "acrylic" => EffectsBuilder::new()
                .effect(Effect::Acrylic)
                .color(if is_dark {
                    Color(11, 13, 18, 180)
                } else {
                    Color(243, 245, 249, 210)
                })
                .build(),
            _ => unreachable!(),
        };
        if window.set_effects(Some(cfg)).is_ok() {
            applied_effect = normalized_effect;
        } else {
            let _ = window.set_effects(None);
        }
    }

    Ok(WindowAppearanceResult {
        theme_mode: if is_dark { "dark" } else { "light" }.to_string(),
        effect: applied_effect.to_string(),
    })
}

#[tauri::command]
async fn open_download_dir(state: State<'_, AppState>) -> Result<String, String> {
    let configured = state.settings.read().await.default_download_dir.trim().to_string();
    let dir = if configured.is_empty() {
        AppSettings::default().default_download_dir
    } else {
        configured
    };
    let _ = std::fs::create_dir_all(&dir);
    open_path(dir.clone(), false).await?;
    Ok(dir)
}

// ===================== Transcript Search (local, 0 tokens) =====================

#[tauri::command]
async fn list_transcript_index(state: State<'_, AppState>) -> Result<Vec<TranscriptIndexEntry>, String> {
    let idx = state.transcript_index.read().await;
    let mut entries: Vec<TranscriptIndexEntry> = idx.values().map(|d| d.entry()).collect();
    entries.sort_by(|a, b| b.indexed_at.cmp(&a.indexed_at));
    Ok(entries)
}

#[tauri::command]
async fn get_transcript(state: State<'_, AppState>, video_id: String) -> Result<TranscriptDoc, String> {
    state
        .transcript_index
        .read()
        .await
        .get(&video_id)
        .map(|d| d.doc.clone())
        .ok_or_else(|| "This video's transcript is not indexed yet.".to_string())
}

#[tauri::command]
async fn remove_transcripts(state: State<'_, AppState>, video_ids: Vec<String>) -> Result<usize, String> {
    let mut idx = state.transcript_index.write().await;
    let mut removed = 0usize;
    for id in &video_ids {
        if idx.remove(id).is_some() {
            removed += 1;
        }
        transcripts::delete_doc(&state.storage.data_dir, id);
    }
    Ok(removed)
}

#[tauri::command]
async fn search_transcripts(
    state: State<'_, AppState>,
    query: String,
    video_ids: Option<Vec<String>>,
) -> Result<TranscriptSearchResponse, String> {
    let started = std::time::Instant::now();
    let docs: Vec<Arc<IndexedDoc>> = {
        let idx = state.transcript_index.read().await;
        match video_ids {
            Some(ids) if !ids.is_empty() => ids.iter().filter_map(|id| idx.get(id).cloned()).collect(),
            _ => idx.values().cloned().collect(),
        }
    };
    let searched_videos = docs.len();
    let q = query.clone();
    let (results, total_hits) = tokio::task::spawn_blocking(move || transcripts::search_docs(&docs, &q))
        .await
        .map_err(|e| e.to_string())?;
    Ok(TranscriptSearchResponse {
        query,
        results,
        total_hits,
        searched_videos,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[tauri::command]
async fn cancel_transcript_index(state: State<'_, AppState>) -> Result<(), String> {
    state.transcript_cancel.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
async fn index_transcripts(
    app: AppHandle,
    state: State<'_, AppState>,
    items: Vec<VideoItem>,
    force: Option<bool>,
) -> Result<TranscriptIndexReport, String> {
    if state.transcript_indexing.swap(true, Ordering::SeqCst) {
        return Err("Transcript indexing is already running.".to_string());
    }
    let _guard = InFlightGuard(state.transcript_indexing.clone());
    state.transcript_cancel.store(false, Ordering::SeqCst);

    let settings = state.settings.read().await.clone();
    let force = force.unwrap_or(false);
    let mut report = TranscriptIndexReport::default();
    let mut todo: Vec<VideoItem> = Vec::new();
    {
        let idx = state.transcript_index.read().await;
        let mut seen = HashSet::new();
        for it in items {
            if it.video_id.trim().is_empty() || it.url.trim().is_empty() || !seen.insert(it.video_id.clone()) {
                continue;
            }
            if !force && idx.contains_key(&it.video_id) {
                report.skipped += 1;
                continue;
            }
            todo.push(it);
        }
    }

    let total = todo.len();
    let bin_dir = state.storage.bin_dir.clone();
    let data_dir = state.storage.data_dir.clone();
    let index = state.transcript_index.clone();
    let cancel = state.transcript_cancel.clone();
    let sem = Arc::new(tokio::sync::Semaphore::new(3));
    let mut set = tokio::task::JoinSet::new();
    for it in todo {
        let sem = sem.clone();
        let bin_dir = bin_dir.clone();
        let settings = settings.clone();
        let cancel = cancel.clone();
        set.spawn(async move {
            let _permit = sem.acquire_owned().await.ok();
            if cancel.load(Ordering::SeqCst) {
                return (it, Err("cancelled".to_string()));
            }
            let res = ytdlp::fetch_subtitle_vtt(&bin_dir, &it.url, &settings).await;
            (it, res)
        });
    }

    let mut done = 0usize;
    while let Some(joined) = set.join_next().await {
        done += 1;
        let Ok((it, res)) = joined else {
            report.failed += 1;
            continue;
        };
        match res {
            Ok((lang, raw)) => {
                let segments: Vec<TranscriptSegment> = ytdlp::vtt_to_segments(&raw)
                    .into_iter()
                    .map(|(start, text)| TranscriptSegment { start, text })
                    .collect();
                if segments.is_empty() {
                    report.failed += 1;
                    if report.errors.len() < 6 {
                        report.errors.push(format!("{}: captions were empty", it.title.chars().take(48).collect::<String>()));
                    }
                } else {
                    let doc = TranscriptDoc {
                        video_id: it.video_id.clone(),
                        title: it.title.clone(),
                        channel: it.channel.clone(),
                        url: it.url.clone(),
                        duration: it.duration,
                        thumbnail_url: it.thumbnail_url.clone(),
                        lang,
                        indexed_at: Utc::now().to_rfc3339(),
                        segments,
                    };
                    match transcripts::save_doc(&data_dir, &doc) {
                        Ok(()) => {
                            index
                                .write()
                                .await
                                .insert(doc.video_id.clone(), Arc::new(IndexedDoc::new(doc)));
                            report.indexed += 1;
                        }
                        Err(e) => {
                            report.failed += 1;
                            if report.errors.len() < 6 {
                                report.errors.push(e);
                            }
                        }
                    }
                }
            }
            Err(e) if e == "cancelled" => {}
            Err(e) => {
                report.failed += 1;
                if report.errors.len() < 6 {
                    let first = e.lines().rev().find(|l| !l.trim().is_empty()).unwrap_or("").trim().to_string();
                    report.errors.push(format!(
                        "{}: {}",
                        it.title.chars().take(48).collect::<String>(),
                        first.chars().take(160).collect::<String>()
                    ));
                }
            }
        }
        let _ = app.emit(
            "transcript-index-progress",
            TranscriptIndexProgress {
                done,
                total,
                indexed: report.indexed,
                failed: report.failed,
                current_title: it.title.clone(),
            },
        );
    }
    report.cancelled = cancel.load(Ordering::SeqCst);
    Ok(report)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let storage = Storage::new();
    let settings = storage.load_settings();
    let bookmarks = storage.load_bookmarks();
    let ai_cache = storage.load_ai_cache();
    let ai_search_cache = storage.load_ai_search_cache();
    let ai_theme_cache = storage.load_ai_theme_cache();
    let mut ai_usage = storage.load_ai_usage();
    ai::normalize_usage_day(&mut ai_usage);
    let downloads = DownloadManager::new(storage.clone(), settings.max_concurrent_downloads);
    let transcript_index: TranscriptIndex =
        Arc::new(RwLock::new(transcripts::load_all(&storage.data_dir)));

    let app_state = AppState {
        storage,
        settings: RwLock::new(settings),
        bookmarks: RwLock::new(bookmarks),
        downloads,
        active_fetch_pid: Arc::new(Mutex::new(None)),
        ai_cache: RwLock::new(ai_cache),
        ai_search_cache: RwLock::new(ai_search_cache),
        ai_theme_cache: RwLock::new(ai_theme_cache),
        ai_usage: Mutex::new(ai_usage),
        ai_in_flight: Arc::new(AtomicBool::new(false)),
        transcript_cache: Mutex::new(HashMap::new()),
        transcript_index,
        transcript_indexing: Arc::new(AtomicBool::new(false)),
        transcript_cancel: Arc::new(AtomicBool::new(false)),
    };

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .manage(app_state)
        .invoke_handler(tauri::generate_handler![
            get_initial_state,
            save_settings,
            save_bookmarks,
            check_tools_status,
            repair_tools,
            fetch_videos,
            fetch_youtube_candidates,
            fetch_bookmark_candidates,
            stop_fetch,
            import_url_file,
            fetch_formats,
            enqueue_downloads,
            cancel_download,
            cancel_all_downloads,
            retry_download,
            clear_history,
            compute_analytics,
            save_transcript,
            batch_transcripts,
            export_comments,
            export_items,
            save_thumbnail,
            prepare_ai_summary,
            summarize_video,
            prepare_ai_catalog_search,
            run_ai_catalog_search,
            prepare_ai_themes,
            discover_ai_themes,
            get_ai_usage,
            clear_ai_cache,
            reset_ai_usage_today,
            test_gemini_key,
            write_text_file,
            open_path,
            open_archive_file,
            reset_archive_file,
            stat_paths,
            remove_history_jobs,
            open_download_dir,
            set_window_appearance,
            list_transcript_index,
            get_transcript,
            remove_transcripts,
            search_transcripts,
            cancel_transcript_index,
            index_transcripts,
        ])
        .run(tauri::generate_context!())
        .expect("error while running YouTube Swiss Knife");
}
