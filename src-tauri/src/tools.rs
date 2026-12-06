use crate::models::ToolStatus;
use std::env;
use std::fs;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter};
use tokio::process::Command;

#[cfg(windows)]
pub const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn configure_hidden_cmd(cmd: &mut Command) {
    #[cfg(windows)]
    {
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
}

fn find_in_path(binary: &str) -> Option<PathBuf> {
    let path_var = env::var_os("PATH")?;
    for dir in env::split_paths(&path_var) {
        let candidate = dir.join(binary);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

fn valid_file(path: &Path) -> bool {
    path.is_file() && path.metadata().map(|m| m.len() > 0).unwrap_or(false)
}

pub fn find_ytdlp(bin_dir: &Path) -> Option<PathBuf> {
    let exe = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
    let local = bin_dir.join(exe);
    if valid_file(&local) {
        return Some(local);
    }
    if let Some(p) = find_in_path(exe) {
        return Some(p);
    }
    None
}

pub fn find_ffmpeg_dir(bin_dir: &Path) -> Option<PathBuf> {
    let (ff, fp) = if cfg!(windows) {
        ("ffmpeg.exe", "ffprobe.exe")
    } else {
        ("ffmpeg", "ffprobe")
    };
    if valid_file(&bin_dir.join(ff)) && valid_file(&bin_dir.join(fp)) {
        return Some(bin_dir.to_path_buf());
    }
    if let (Some(a), Some(b)) = (find_in_path(ff), find_in_path(fp)) {
        if let (Some(da), Some(db)) = (a.parent(), b.parent()) {
            if da == db {
                return Some(da.to_path_buf());
            }
        }
    }
    // Check existing yt_swiss_knife/bin fallback on local machine if present
    if let Some(user_dirs) = directories::UserDirs::new() {
        let legacy = user_dirs
            .home_dir()
            .join("OneDrive")
            .join("Desktop")
            .join("diverse_tools")
            .join("yt_swiss_knife")
            .join("bin");
        if valid_file(&legacy.join(ff)) && valid_file(&legacy.join(fp)) {
            return Some(legacy);
        }
    }
    None
}

pub fn find_js_runtime() -> Option<String> {
    for name in ["deno", "node"] {
        let exe = if cfg!(windows) {
            format!("{name}.exe")
        } else {
            name.to_string()
        };
        if find_in_path(&exe).is_some() {
            return Some(name.to_string());
        }
    }
    None
}

pub async fn check_tools(bin_dir: &Path) -> ToolStatus {
    let ytdlp = find_ytdlp(bin_dir);
    let mut version = "unavailable".to_string();
    let ytdlp_path = ytdlp
        .as_ref()
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_default();

    if let Some(ref exe) = ytdlp {
        let mut cmd = Command::new(exe);
        cmd.arg("--version");
        configure_hidden_cmd(&mut cmd);
        if let Ok(out) = cmd.output().await {
            if out.status.success() {
                let v = String::from_utf8_lossy(&out.stdout).trim().to_string();
                if !v.is_empty() {
                    version = v;
                }
            }
        }
    }

    let ffmpeg_dir = find_ffmpeg_dir(bin_dir);
    let js = find_js_runtime();

    ToolStatus {
        ytdlp_ready: ytdlp.is_some(),
        ytdlp_version: version,
        ytdlp_path,
        ffmpeg_ready: ffmpeg_dir.is_some(),
        ffmpeg_dir: ffmpeg_dir
            .map(|p| p.to_string_lossy().to_string())
            .unwrap_or_default(),
        js_ready: js.is_some(),
        js_runtime: js.unwrap_or_default(),
    }
}

pub async fn download_standalone_ytdlp(bin_dir: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
    let url = if cfg!(windows) {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    } else if cfg!(target_os = "macos") {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_macos"
    } else {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp_linux"
    };
    let client = reqwest::Client::builder()
        .user_agent("YouTube-Swiss-Knife/2.0")
        .build()
        .map_err(|e| e.to_string())?;
    let bytes = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to download yt-dlp: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Failed to download yt-dlp: {e}"))?
        .bytes()
        .await
        .map_err(|e| e.to_string())?;

    let target = bin_dir.join(if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" });
    let tmp = bin_dir.join("yt-dlp.tmp");
    fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(0o755));
    }
    fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

pub async fn ensure_ffmpeg_windows(app: &AppHandle, bin_dir: &Path) -> Result<bool, String> {
    if find_ffmpeg_dir(bin_dir).is_some() {
        return Ok(false);
    }
    if !cfg!(windows) {
        return Err(
            "ffmpeg/ffprobe not found in PATH. Install with your package manager (e.g. sudo apt install ffmpeg)."
                .to_string(),
        );
    }

    fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
    let url = "https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip";
    let _ = app.emit(
        "tool-progress",
        serde_json::json!({ "message": "Downloading ffmpeg & ffprobe for Windows…" }),
    );

    let client = reqwest::Client::builder()
        .user_agent("YouTube-Swiss-Knife/2.0")
        .build()
        .map_err(|e| e.to_string())?;
    let mut resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("Failed to download ffmpeg: {e}"))?
        .error_for_status()
        .map_err(|e| format!("Failed to download ffmpeg: {e}"))?;

    let total = resp.content_length().unwrap_or(0);
    let tmp_zip = std::env::temp_dir().join(format!("ytswk-ffmpeg-{}.zip", uuid::Uuid::new_v4()));
    let mut out_file = fs::File::create(&tmp_zip).map_err(|e| e.to_string())?;
    let mut received: u64 = 0;
    let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);

    while let Some(chunk) = resp.chunk().await.map_err(|e| e.to_string())? {
        out_file.write_all(&chunk).map_err(|e| e.to_string())?;
        received += chunk.len() as u64;
        if last_emit.elapsed().as_millis() >= 250 {
            last_emit = std::time::Instant::now();
            let mb = received as f64 / 1_048_576.0;
            let msg = if total > 0 {
                format!(
                    "Downloading ffmpeg ({mb:.1} MB / {:.1} MB)…",
                    total as f64 / 1_048_576.0
                )
            } else {
                format!("Downloading ffmpeg ({mb:.1} MB)…")
            };
            let _ = app.emit("tool-progress", serde_json::json!({ "message": msg }));
        }
    }
    drop(out_file);

    let _ = app.emit(
        "tool-progress",
        serde_json::json!({ "message": "Extracting ffmpeg.exe & ffprobe.exe…" }),
    );

    let bin_owned = bin_dir.to_path_buf();
    let zip_path = tmp_zip.clone();
    let extract_res = tokio::task::spawn_blocking(move || -> Result<(), String> {
        let file = fs::File::open(&zip_path).map_err(|e| e.to_string())?;
        let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
        for target_name in ["ffmpeg.exe", "ffprobe.exe"] {
            let suffix = format!("/bin/{target_name}");
            let mut found = false;
            for i in 0..archive.len() {
                let mut entry = archive.by_index(i).map_err(|e| e.to_string())?;
                if entry.name().to_lowercase().ends_with(&suffix) {
                    let tmp_bin = bin_owned.join(format!("{target_name}.tmp"));
                    let mut dst = fs::File::create(&tmp_bin).map_err(|e| e.to_string())?;
                    let mut buf = [0u8; 64 * 1024];
                    loop {
                        let n = entry.read(&mut buf).map_err(|e| e.to_string())?;
                        if n == 0 {
                            break;
                        }
                        dst.write_all(&buf[..n]).map_err(|e| e.to_string())?;
                    }
                    drop(dst);
                    fs::rename(&tmp_bin, bin_owned.join(target_name)).map_err(|e| e.to_string())?;
                    found = true;
                    break;
                }
            }
            if !found {
                return Err(format!("{target_name} was missing from the ffmpeg archive."));
            }
        }
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?;

    let _ = fs::remove_file(&tmp_zip);
    extract_res?;
    Ok(true)
}

pub async fn update_or_install_tools(app: &AppHandle, bin_dir: &Path) -> Result<String, String> {
    let mut notes = Vec::new();
    let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
    let local = bin_dir.join(exe_name);

    let _ = app.emit(
        "tool-progress",
        serde_json::json!({ "message": "Checking / updating yt-dlp…" }),
    );
    if valid_file(&local) {
        let mut cmd = Command::new(&local);
        cmd.arg("-U");
        configure_hidden_cmd(&mut cmd);
        match cmd.output().await {
            Ok(out) if out.status.success() => {
                let text = format!(
                    "{}{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                let line = text
                    .lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("yt-dlp is up to date.");
                notes.push(line.trim().to_string());
            }
            _ => {
                download_standalone_ytdlp(bin_dir).await?;
                notes.push("Installed latest standalone yt-dlp.".to_string());
            }
        }
    } else {
        download_standalone_ytdlp(bin_dir).await?;
        notes.push("Installed latest standalone yt-dlp.".to_string());
    }

    match ensure_ffmpeg_windows(app, bin_dir).await {
        Ok(true) => notes.push("Installed ffmpeg & ffprobe.".to_string()),
        Ok(false) => notes.push("ffmpeg verified.".to_string()),
        Err(err) => notes.push(err),
    }

    Ok(notes.join(" "))
}
