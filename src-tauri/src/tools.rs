use crate::models::ToolStatus;
use std::env;
use std::path::{Path, PathBuf};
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
    // Check existing yt_swiss_knife/bin fallback on user's machine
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
    std::fs::create_dir_all(bin_dir).map_err(|e| e.to_string())?;
    let url = if cfg!(windows) {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe"
    } else {
        "https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp"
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
    std::fs::write(&tmp, &bytes).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
    Ok(target)
}

pub async fn update_or_install_ytdlp(bin_dir: &Path) -> Result<String, String> {
    let exe_name = if cfg!(windows) { "yt-dlp.exe" } else { "yt-dlp" };
    let local = bin_dir.join(exe_name);
    if valid_file(&local) {
        let mut cmd = Command::new(&local);
        cmd.arg("-U");
        configure_hidden_cmd(&mut cmd);
        let out = cmd.output().await.map_err(|e| e.to_string())?;
        let text = format!(
            "{}{}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        )
        .trim()
        .to_string();
        if out.status.success() {
            return Ok(if text.is_empty() {
                "yt-dlp is up to date.".to_string()
            } else {
                text.lines().last().unwrap_or("yt-dlp updated.").to_string()
            });
        }
    }
    download_standalone_ytdlp(bin_dir).await?;
    Ok("Installed latest standalone yt-dlp binary.".to_string())
}
