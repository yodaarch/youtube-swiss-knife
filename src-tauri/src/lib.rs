mod ai;
mod analytics;
mod models;
mod queue;
mod storage;
mod tools;
mod ytdlp;

use models::{
    AnalyticsSummary, AppSettings, Bookmark, DownloadJob, FetchResponse, FormatInfo, ToolStatus,
    VideoItem,
};
use queue::DownloadManager;
use std::path::PathBuf;
use std::sync::Arc;
use storage::Storage;
use tauri::{AppHandle, State};
use tokio::sync::{Mutex, RwLock};

pub struct AppState {
    pub storage: Storage,
    pub settings: RwLock<AppSettings>,
    pub bookmarks: RwLock<Vec<Bookmark>>,
    pub downloads: DownloadManager,
    pub active_fetch_pid: Arc<Mutex<Option<u32>>>,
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
        .map(|l| l.trim().to_string())
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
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
) -> Result<(), String> {
    let include_titles = state.settings.read().await.include_titles_on_export;
    ytdlp::export_items_file(&items, PathBuf::from(&destination).as_path(), include_titles)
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

#[tauri::command]
async fn summarize_video(
    state: State<'_, AppState>,
    url: String,
    style: String,
) -> Result<String, String> {
    let settings = state.settings.read().await.clone();
    let transcript =
        ytdlp::fetch_transcript_text(&state.storage.bin_dir, &url, "txt", &settings).await?;
    ai::summarize_transcript(&transcript, &settings, &style).await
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let storage = Storage::new();
    let settings = storage.load_settings();
    let bookmarks = storage.load_bookmarks();
    let downloads = DownloadManager::new(storage.clone(), settings.max_concurrent_downloads);

    let app_state = AppState {
        storage,
        settings: RwLock::new(settings),
        bookmarks: RwLock::new(bookmarks),
        downloads,
        active_fetch_pid: Arc::new(Mutex::new(None)),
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
            stop_fetch,
            import_url_file,
            fetch_formats,
            enqueue_downloads,
            cancel_download,
            retry_download,
            clear_history,
            compute_analytics,
            save_transcript,
            batch_transcripts,
            export_comments,
            export_items,
            save_thumbnail,
            summarize_video,
            write_text_file,
            open_path,
            open_archive_file,
            reset_archive_file,
        ])
        .run(tauri::generate_context!())
        .expect("error while running YouTube Swiss Knife");
}
