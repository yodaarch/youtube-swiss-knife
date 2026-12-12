use crate::models::{AppSettings, ChannelInfo, FetchResponse, FormatInfo, VideoItem};
use crate::tools::{configure_hidden_cmd, find_ffmpeg_dir, find_ytdlp};
use regex::Regex;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, OnceLock};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::Mutex;
use url::Url;

pub fn strip_ansi(input: &str) -> String {
    let re = Regex::new(r"\x1b\[[0-?]*[ -/]*[@-~]").unwrap();
    re.replace_all(input, "").to_string()
}

pub fn normalize_input(raw: &str, search_limit: Option<usize>) -> Result<String, String> {
    let value = raw.trim();
    if value.is_empty() {
        return Err("Enter a URL or search phrase.".to_string());
    }
    let bare_url = Regex::new(r"^(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?::\d+)?(?:/.*)?$").unwrap();
    if !value.contains("://") {
        if value.contains(' ') || !bare_url.is_match(value) {
            let count = search_limit.unwrap_or(15).clamp(1, 200);
            return Ok(format!("ytsearch{count}:{value}"));
        }
        return Ok(format!("https://{value}"));
    }
    let parsed = Url::parse(value).map_err(|_| "Enter a valid http/https URL.".to_string())?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("Only http and https URLs are supported.".to_string());
    }
    Ok(value.to_string())
}

fn route_content_tab(url: &str, tab: &str) -> String {
    if matches!(tab, "" | "All") || url.starts_with("ytsearch") {
        return url.to_string();
    }
    let Ok(mut parsed) = Url::parse(url) else {
        return url.to_string();
    };
    let host = parsed.host_str().unwrap_or("").to_lowercase();
    if host != "youtube.com" && !host.ends_with(".youtube.com") {
        return url.to_string();
    }
    let path = parsed.path().to_string();
    if path == "/watch" || path.starts_with("/shorts/") || path.starts_with("/live/") {
        return url.to_string();
    }
    let suffix = match tab {
        "Videos" => "/videos",
        "Shorts" => "/shorts",
        "Live" => "/streams",
        _ => return url.to_string(),
    };
    let mut clean_path = path.trim_end_matches('/').to_string();
    for known in ["/videos", "/shorts", "/streams", "/featured", "/playlists", "/about"] {
        if clean_path.to_lowercase().ends_with(known) {
            clean_path.truncate(clean_path.len() - known.len());
            break;
        }
    }
    parsed.set_path(&format!("{clean_path}{suffix}"));
    parsed.set_query(None);
    parsed.to_string()
}

pub fn apply_network_args(args: &mut Vec<String>, settings: &AppSettings) -> Result<(), String> {
    args.push("--retries".into());
    args.push(settings.retries.to_string());
    args.push("--fragment-retries".into());
    args.push(settings.retries.to_string());

    let proxy = settings.proxy_url.trim();
    if !proxy.is_empty() {
        args.push("--proxy".into());
        args.push(proxy.to_string());
    }

    match settings.cookie_source.trim().to_lowercase().as_str() {
        "file" => {
            let p = PathBuf::from(settings.cookie_file_path.trim());
            if !p.is_file() {
                return Err("The selected cookies.txt file does not exist.".to_string());
            }
            args.push("--cookies".into());
            args.push(p.to_string_lossy().to_string());
        }
        browser @ ("chrome" | "firefox" | "edge" | "brave") => {
            args.push("--cookies-from-browser".into());
            args.push(browser.to_string());
        }
        _ => {}
    }
    Ok(())
}

fn detect_source_kind(url: &str) -> String {
    if url.starts_with("ytsearch") {
        return "search".to_string();
    }
    if let Ok(p) = Url::parse(url) {
        let path = p.path().trim_end_matches('/').to_lowercase();
        let host = p.host_str().unwrap_or("").to_lowercase();
        let has_list = p.query_pairs().any(|(k, _)| k == "list");
        let has_v = p.query_pairs().any(|(k, _)| k == "v");
        if has_list && path == "/playlist" {
            return "playlist".to_string();
        }
        if (path == "/watch" && has_v)
            || host == "youtu.be"
            || path.starts_with("/shorts/")
            || path.starts_with("/live/")
        {
            return "video".to_string();
        }
        return "channel".to_string();
    }
    "generic".to_string()
}

fn parse_video_entry(entry: &Value, index: usize, fallback_channel: &str) -> VideoItem {
    let vid = entry
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let extractor = entry
        .get("extractor_key")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_lowercase();
    let mut webpage = entry
        .get("webpage_url")
        .and_then(|v| v.as_str())
        .or_else(|| entry.get("url").and_then(|v| v.as_str()))
        .unwrap_or("")
        .to_string();
    if (extractor.contains("youtube") || webpage.is_empty() || !webpage.starts_with("http"))
        && vid.len() == 11
    {
        webpage = format!("https://www.youtube.com/watch?v={vid}");
    }
    let thumb = entry
        .get("thumbnail")
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .or_else(|| {
            entry
                .get("thumbnails")
                .and_then(|v| v.as_array())
                .and_then(|arr| arr.last())
                .and_then(|t| t.get("url"))
                .and_then(|u| u.as_str())
                .map(|s| s.to_string())
        })
        .or_else(|| {
            if vid.len() == 11 {
                Some(format!("https://i.ytimg.com/vi/{vid}/hqdefault.jpg"))
            } else {
                None
            }
        });
    let channel = entry
        .get("channel")
        .or_else(|| entry.get("uploader"))
        .or_else(|| entry.get("playlist_uploader"))
        .and_then(|v| v.as_str())
        .unwrap_or(fallback_channel)
        .to_string();

    let desc_snippet = entry
        .get("description")
        .and_then(|v| v.as_str())
        .map(|s| s.split_whitespace().collect::<Vec<_>>().join(" "))
        .filter(|s| !s.is_empty())
        .map(|s| {
            if s.chars().count() > 180 {
                format!("{}…", s.chars().take(179).collect::<String>())
            } else {
                s
            }
        });

    VideoItem {
        index,
        video_id: vid,
        title: entry
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or("Untitled")
            .to_string(),
        url: webpage,
        channel,
        views: entry.get("view_count").and_then(|v| v.as_u64()),
        likes: entry.get("like_count").and_then(|v| v.as_u64()),
        duration: entry
            .get("duration")
            .and_then(|v| v.as_f64().map(|d| d.round().max(0.0) as u64)),
        upload_date: entry
            .get("upload_date")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string()),
        filesize_approx: entry
            .get("filesize_approx")
            .or_else(|| entry.get("filesize"))
            .and_then(|v| v.as_u64()),
        thumbnail_url: thumb,
        description: desc_snippet,
        media_type: if entry.get("is_live").and_then(|v| v.as_bool()).unwrap_or(false) {
            "stream".to_string()
        } else {
            "video".to_string()
        },
    }
}

pub async fn fetch_videos(
    app: &AppHandle,
    bin_dir: &Path,
    raw_url: &str,
    limit: Option<usize>,
    deep: bool,
    content_tab: &str,
    settings: &AppSettings,
    active_fetch_pid: Arc<Mutex<Option<u32>>>,
) -> Result<FetchResponse, String> {
    let exe = find_ytdlp(bin_dir)
        .ok_or_else(|| "yt-dlp not found. Click Verify / Repair to install it.".to_string())?;
    let normalized = route_content_tab(&normalize_input(raw_url, limit)?, content_tab);

    let mut args = vec![
        "--dump-json".to_string(),
        "--skip-download".to_string(),
        "--ignore-errors".to_string(),
        "--no-warnings".to_string(),
    ];
    if !deep {
        args.push("--flat-playlist".to_string());
    }
    if let Some(lim) = limit {
        args.push("--playlist-end".to_string());
        args.push(lim.to_string());
    }
    apply_network_args(&mut args, settings)?;
    args.push(normalized.clone());

    let mut cmd = Command::new(&exe);
    cmd.args(&args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    configure_hidden_cmd(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to start yt-dlp: {e}"))?;
    let pid = child.id();
    {
        let mut guard = active_fetch_pid.lock().await;
        *guard = pid;
    }

    let stdout = child.stdout.take().ok_or("Missing stdout")?;
    let stderr = child.stderr.take().ok_or("Missing stderr")?;
    let mut out_lines = BufReader::new(stdout).lines();
    let mut err_lines = BufReader::new(stderr).lines();

    let mut items = Vec::new();
    let mut warnings = Vec::new();
    let mut channel_name = String::new();
    let mut channel_url = normalized.clone();
    let mut subscribers = None;
    let mut description = String::new();

    let err_handle = tokio::spawn(async move {
        let mut errs = Vec::new();
        while let Ok(Some(line)) = err_lines.next_line().await {
            let clean = strip_ansi(&line).trim().to_string();
            if !clean.is_empty() {
                errs.push(clean);
            }
        }
        errs
    });

    while let Ok(Some(line)) = out_lines.next_line().await {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        if let Ok(val) = serde_json::from_str::<Value>(trimmed) {
            if channel_name.is_empty() {
                channel_name = val
                    .get("playlist_channel")
                    .or_else(|| val.get("playlist_uploader"))
                    .or_else(|| val.get("channel"))
                    .or_else(|| val.get("uploader"))
                    .or_else(|| val.get("playlist_title"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
            }
            if subscribers.is_none() {
                subscribers = val.get("channel_follower_count").and_then(|v| v.as_u64());
            }
            if description.is_empty() {
                description = val
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .chars()
                    .take(400)
                    .collect();
            }
            if let Some(wp) = val.get("playlist_webpage_url").and_then(|v| v.as_str()) {
                channel_url = wp.to_string();
            }
            let item = parse_video_entry(&val, items.len() + 1, &channel_name);
            items.push(item);
            if items.len() % 5 == 0 || items.len() == 1 {
                let _ = app.emit(
                    "fetch-progress",
                    serde_json::json!({ "count": items.len(), "message": format!("Loaded {} video(s)…", items.len()) }),
                );
            }
        }
    }

    let status = child.wait().await.map_err(|e| e.to_string())?;
    {
        let mut guard = active_fetch_pid.lock().await;
        if *guard == pid {
            *guard = None;
        }
    }

    if let Ok(errs) = err_handle.await {
        warnings.extend(errs);
    }

    if !status.success() && items.is_empty() {
        let detail = warnings.join("\n");
        if detail.is_empty() {
            return Err("Fetch stopped or returned no videos.".to_string());
        }
        return Err(detail);
    }

    let channel = ChannelInfo {
        name: if channel_name.is_empty() {
            normalized.clone()
        } else {
            channel_name
        },
        url: channel_url,
        subscribers,
        description,
        source_kind: detect_source_kind(&normalized),
    };

    Ok(FetchResponse {
        channel,
        items,
        warnings,
    })
}

pub async fn fetch_formats(
    bin_dir: &Path,
    video_url: &str,
    settings: &AppSettings,
) -> Result<Vec<FormatInfo>, String> {
    let exe = find_ytdlp(bin_dir)
        .ok_or_else(|| "yt-dlp not found. Click Verify / Repair first.".to_string())?;
    let mut args = vec![
        "-J".to_string(),
        "--no-playlist".to_string(),
        "--no-warnings".to_string(),
    ];
    apply_network_args(&mut args, settings)?;
    args.push(video_url.to_string());

    let mut cmd = Command::new(&exe);
    cmd.args(&args);
    configure_hidden_cmd(&mut cmd);
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(strip_ansi(&String::from_utf8_lossy(&out.stderr)).trim().to_string());
    }
    let val: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let mut result = Vec::new();
    if let Some(arr) = val.get("formats").and_then(|v| v.as_array()) {
        for f in arr {
            let vcodec = f.get("vcodec").and_then(|v| v.as_str()).unwrap_or("none").to_string();
            let acodec = f.get("acodec").and_then(|v| v.as_str()).unwrap_or("none").to_string();
            if vcodec == "none" && acodec == "none" {
                continue;
            }
            let ext = f.get("ext").and_then(|v| v.as_str()).unwrap_or("").to_string();
            if ext == "mhtml" {
                continue;
            }
            let resolution = f
                .get("resolution")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string())
                .or_else(|| {
                    let w = f.get("width").and_then(|v| v.as_u64());
                    let h = f.get("height").and_then(|v| v.as_u64());
                    match (w, h) {
                        (Some(w), Some(h)) => Some(format!("{w}x{h}")),
                        _ => None,
                    }
                })
                .unwrap_or_else(|| "audio only".to_string());

            result.push(FormatInfo {
                format_id: f.get("format_id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                ext,
                resolution,
                fps: f.get("fps").and_then(|v| v.as_f64()),
                is_audio_only: vcodec == "none",
                is_video_only: acodec == "none",
                vcodec,
                acodec,
                abr: f.get("abr").and_then(|v| v.as_f64()),
                filesize: f
                    .get("filesize")
                    .or_else(|| f.get("filesize_approx"))
                    .and_then(|v| v.as_u64()),
                note: f.get("format_note").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            });
        }
    }
    result.reverse();
    Ok(result)
}

fn unescape_html(input: &str) -> String {
    input
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&nbsp;", " ")
}

fn clean_vtt_line(line: &str) -> String {
    static TAG_RE: OnceLock<Regex> = OnceLock::new();
    let tag_re = TAG_RE.get_or_init(|| Regex::new(r"<[^>]+>").unwrap());
    let unescaped = unescape_html(&tag_re.replace_all(line, ""));
    unescaped.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn trim_word_overlap(prev: &str, next: &str) -> String {
    let prev_words: Vec<&str> = prev.split_whitespace().collect();
    let next_words: Vec<&str> = next.split_whitespace().collect();
    let max_k = prev_words.len().min(next_words.len()).min(12);
    for k in (3..=max_k).rev() {
        let suffix = &prev_words[prev_words.len() - k..];
        let prefix = &next_words[..k];
        if suffix
            .iter()
            .zip(prefix.iter())
            .all(|(a, b)| a.eq_ignore_ascii_case(b))
        {
            return next_words[k..].join(" ");
        }
    }
    next.to_string()
}

pub fn vtt_to_clean_text(content: &str) -> String {
    let mut lines: Vec<String> = Vec::new();
    let mut in_note = false;
    for raw in content.lines() {
        let line = raw.trim();
        if line.starts_with("NOTE") {
            in_note = true;
            continue;
        }
        if in_note {
            if line.is_empty() {
                in_note = false;
            }
            continue;
        }
        if line.is_empty()
            || line.starts_with("WEBVTT")
            || line.starts_with("Kind:")
            || line.starts_with("Language:")
            || line.starts_with("STYLE")
            || line.starts_with("REGION")
            || line.contains("-->")
            || line.chars().all(|c| c.is_ascii_digit())
        {
            continue;
        }
        let clean = clean_vtt_line(line);
        if clean.is_empty() {
            continue;
        }
        if lines
            .iter()
            .rev()
            .take(3)
            .any(|prev| prev.eq_ignore_ascii_case(&clean))
        {
            continue;
        }
        if let Some(last) = lines.last_mut() {
            let last_low = last.to_lowercase();
            let clean_low = clean.to_lowercase();
            if clean_low.starts_with(&last_low) {
                *last = clean;
                continue;
            }
            if last_low.starts_with(&clean_low) {
                continue;
            }
            let deduped = trim_word_overlap(last, &clean);
            if deduped.is_empty() {
                continue;
            }
            lines.push(deduped);
        } else {
            lines.push(clean);
        }
    }
    lines.join("\n")
}

fn to_srt_timestamp(raw: &str) -> String {
    let token = raw.split_whitespace().next().unwrap_or(raw).replace(',', ".");
    let parts: Vec<&str> = token.split(':').collect();
    let (h, m, s_ms) = match parts.len() {
        3 => (parts[0], parts[1], parts[2]),
        2 => ("00", parts[0], parts[1]),
        _ => return token.replace('.', ","),
    };
    let mut sm = s_ms.split('.');
    let sec = sm.next().unwrap_or("00");
    let ms = format!("{:0<3}", sm.next().unwrap_or("000"));
    format!(
        "{:02}:{:02}:{:02},{}",
        h.parse::<u32>().unwrap_or(0),
        m.parse::<u32>().unwrap_or(0),
        sec.parse::<u32>().unwrap_or(0),
        &ms[..3]
    )
}

pub fn vtt_to_srt(content: &str) -> String {
    let mut out = Vec::new();
    let mut cue: Vec<String> = Vec::new();
    let mut timing: Option<String> = None;
    let mut count = 0usize;
    let mut in_note = false;

    let flush = |out: &mut Vec<String>, cue: &mut Vec<String>, timing: &mut Option<String>, count: &mut usize| {
        if let Some(ref t) = timing {
            if !cue.is_empty() {
                *count += 1;
                out.push(count.to_string());
                out.push(t.clone());
                out.extend(cue.drain(..));
                out.push(String::new());
            }
        }
        cue.clear();
        *timing = None;
    };

    for raw in content.lines() {
        let line = raw.trim();
        if line.starts_with("NOTE") {
            flush(&mut out, &mut cue, &mut timing, &mut count);
            in_note = true;
            continue;
        }
        if in_note {
            if line.is_empty() {
                in_note = false;
            }
            continue;
        }
        if line.is_empty() {
            flush(&mut out, &mut cue, &mut timing, &mut count);
            continue;
        }
        if line.starts_with("WEBVTT")
            || line.starts_with("Kind:")
            || line.starts_with("Language:")
            || line.starts_with("STYLE")
            || line.starts_with("REGION")
        {
            continue;
        }
        if let Some((a, b)) = line.split_once("-->") {
            flush(&mut out, &mut cue, &mut timing, &mut count);
            timing = Some(format!(
                "{} --> {}",
                to_srt_timestamp(a.trim()),
                to_srt_timestamp(b.trim())
            ));
        } else if timing.is_some() {
            let clean = clean_vtt_line(line);
            if !clean.is_empty() {
                cue.push(clean);
            }
        }
    }
    flush(&mut out, &mut cue, &mut timing, &mut count);
    let text = out.join("\n").trim_end().to_string();
    if text.is_empty() {
        text
    } else {
        format!("{text}\n")
    }
}

fn pick_vtt_by_lang(files: &[PathBuf], preferred: &[String]) -> PathBuf {
    let mut sorted = files.to_vec();
    sorted.sort();
    for lang in preferred {
        let code = lang.trim().to_lowercase();
        if code.is_empty() {
            continue;
        }
        if let Some(exact) = sorted.iter().find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_lowercase().ends_with(&format!(".{code}.vtt")))
                .unwrap_or(false)
        }) {
            return exact.clone();
        }
        if let Some(pref) = sorted.iter().find(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .map(|n| {
                    let low = n.to_lowercase();
                    low.contains(&format!(".{code}-")) && low.ends_with(".vtt")
                })
                .unwrap_or(false)
        }) {
            return pref.clone();
        }
    }
    sorted[0].clone()
}

/// Downloads the best-matching subtitle track as raw WebVTT. Returns (language code, raw vtt).
pub async fn fetch_subtitle_vtt(
    bin_dir: &Path,
    url: &str,
    settings: &AppSettings,
) -> Result<(String, String), String> {
    let exe = find_ytdlp(bin_dir)
        .ok_or_else(|| "yt-dlp not found. Click Verify / Repair first.".to_string())?;
    let temp_dir = std::env::temp_dir().join(format!("ytswk-subs-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&temp_dir).map_err(|e| e.to_string())?;

    let langs = if settings.preferred_sub_langs.is_empty() {
        vec!["en".into(), "fr".into(), "ar".into(), "es".into()]
    } else {
        settings.preferred_sub_langs.clone()
    };
    let langs_arg = langs.join(",");

    let mut args = vec![
        "--skip-download".to_string(),
        "--no-playlist".to_string(),
        "--write-subs".to_string(),
        "--write-auto-subs".to_string(),
        "--sub-langs".to_string(),
        langs_arg,
        "--sub-format".to_string(),
        "vtt/best".to_string(),
        "-o".to_string(),
        temp_dir.join("%(id)s.%(ext)s").to_string_lossy().to_string(),
        "--no-warnings".to_string(),
    ];
    apply_network_args(&mut args, settings)?;
    args.push(url.to_string());

    let mut cmd = Command::new(&exe);
    cmd.args(&args);
    configure_hidden_cmd(&mut cmd);
    let out = cmd.output().await.map_err(|e| e.to_string())?;

    let vtts: Vec<PathBuf> = fs::read_dir(&temp_dir)
        .ok()
        .map(|rd| {
            rd.filter_map(|e| e.ok().map(|x| x.path()))
                .filter(|p| p.extension().and_then(|e| e.to_str()) == Some("vtt"))
                .collect()
        })
        .unwrap_or_default();

    let result = if vtts.is_empty() {
        let err = strip_ansi(&String::from_utf8_lossy(&out.stderr)).trim().to_string();
        Err(if err.is_empty() {
            "No subtitles available for this video in the selected languages.".to_string()
        } else {
            err
        })
    } else {
        let chosen = pick_vtt_by_lang(&vtts, &langs);
        let lang = chosen
            .file_stem()
            .and_then(|s| s.to_str())
            .and_then(|s| s.rsplit_once('.').map(|(_, l)| l.to_string()))
            .unwrap_or_default();
        fs::read_to_string(&chosen)
            .map(|raw| (lang, raw))
            .map_err(|e| e.to_string())
    };

    let _ = fs::remove_dir_all(&temp_dir);
    result
}

pub async fn fetch_transcript_text(
    bin_dir: &Path,
    url: &str,
    fmt: &str,
    settings: &AppSettings,
) -> Result<String, String> {
    let (_, raw) = fetch_subtitle_vtt(bin_dir, url, settings).await?;
    Ok(if fmt.eq_ignore_ascii_case("srt") {
        vtt_to_srt(&raw)
    } else {
        format!("{}\n", vtt_to_clean_text(&raw))
    })
}

fn parse_vtt_time(raw: &str) -> Option<f64> {
    let token = raw.split_whitespace().next()?.replace(',', ".");
    let parts: Vec<&str> = token.split(':').collect();
    let (h, m, s) = match parts.len() {
        3 => (parts[0].parse::<f64>().ok()?, parts[1].parse::<f64>().ok()?, parts[2].parse::<f64>().ok()?),
        2 => (0.0, parts[0].parse::<f64>().ok()?, parts[1].parse::<f64>().ok()?),
        _ => return None,
    };
    Some(h * 3600.0 + m * 60.0 + s)
}

/// Converts WebVTT (including YouTube rolling auto-captions) into de-duplicated timed segments.
pub fn vtt_to_segments(content: &str) -> Vec<(f64, String)> {
    let mut segs: Vec<(f64, String)> = Vec::new();
    let mut cur_start: Option<f64> = None;
    let mut in_note = false;
    for raw in content.lines() {
        let line = raw.trim();
        if line.starts_with("NOTE") {
            in_note = true;
            continue;
        }
        if in_note {
            if line.is_empty() {
                in_note = false;
            }
            continue;
        }
        if let Some((a, _)) = line.split_once("-->") {
            cur_start = parse_vtt_time(a.trim());
            continue;
        }
        let Some(start) = cur_start else { continue };
        if line.is_empty()
            || line.starts_with("WEBVTT")
            || line.starts_with("Kind:")
            || line.starts_with("Language:")
        {
            continue;
        }
        let clean = clean_vtt_line(line);
        if clean.is_empty() {
            continue;
        }
        if segs
            .iter()
            .rev()
            .take(3)
            .any(|(_, prev)| prev.eq_ignore_ascii_case(&clean))
        {
            continue;
        }
        if let Some(last) = segs.last_mut() {
            let last_low = last.1.to_lowercase();
            let clean_low = clean.to_lowercase();
            if clean_low.starts_with(&last_low) {
                last.1 = clean;
                continue;
            }
            if last_low.starts_with(&clean_low) {
                continue;
            }
            let deduped = trim_word_overlap(&last.1, &clean);
            if deduped.is_empty() {
                continue;
            }
            segs.push((start, deduped));
        } else {
            segs.push((start, clean));
        }
    }
    segs
}

pub async fn export_comments_file(
    bin_dir: &Path,
    url: &str,
    destination: &Path,
    max_comments: usize,
    settings: &AppSettings,
) -> Result<usize, String> {
    let exe = find_ytdlp(bin_dir)
        .ok_or_else(|| "yt-dlp not found. Click Verify / Repair first.".to_string())?;
    let limit = max_comments.clamp(1, 10_000);
    let mut args = vec![
        "-J".to_string(),
        "--skip-download".to_string(),
        "--no-playlist".to_string(),
        "--write-comments".to_string(),
        "--extractor-args".to_string(),
        format!("youtube:max_comments={limit}"),
        "--no-warnings".to_string(),
    ];
    apply_network_args(&mut args, settings)?;
    args.push(url.to_string());

    let mut cmd = Command::new(&exe);
    cmd.args(&args);
    configure_hidden_cmd(&mut cmd);
    let out = cmd.output().await.map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(strip_ansi(&String::from_utf8_lossy(&out.stderr)).trim().to_string());
    }
    let val: Value = serde_json::from_slice(&out.stdout).map_err(|e| e.to_string())?;
    let raw_comments = val
        .get("comments")
        .and_then(|c| c.as_array())
        .cloned()
        .unwrap_or_default();
    let comments: Vec<&Value> = raw_comments.iter().take(limit).collect();

    let ext = destination
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("csv")
        .to_lowercase();
    if ext == "json" {
        let rows: Vec<Value> = comments
            .iter()
            .map(|c| {
                serde_json::json!({
                    "author": c.get("author").or_else(|| c.get("author_id")).and_then(|v| v.as_str()).unwrap_or(""),
                    "text": c.get("text").and_then(|v| v.as_str()).unwrap_or(""),
                    "likes": c.get("like_count").and_then(|v| v.as_u64()),
                    "timestamp": c.get("timestamp").and_then(|v| v.as_i64()),
                    "replies": c.get("reply_count").and_then(|v| v.as_u64()),
                    "id": c.get("id").and_then(|v| v.as_str()).unwrap_or("")
                })
            })
            .collect();
        fs::write(destination, serde_json::to_string_pretty(&rows).unwrap_or_default())
            .map_err(|e| e.to_string())?;
    } else {
        let mut csv = String::from("\u{feff}author,text,likes,timestamp,replies,id\n");
        for c in &comments {
            let author = csv_escape(c.get("author").or_else(|| c.get("author_id")).and_then(|v| v.as_str()).unwrap_or(""));
            let text = csv_escape(c.get("text").and_then(|v| v.as_str()).unwrap_or(""));
            let likes = c.get("like_count").and_then(|v| v.as_u64()).map(|n| n.to_string()).unwrap_or_default();
            let ts = c.get("timestamp").and_then(|v| v.as_i64()).map(|n| n.to_string()).unwrap_or_default();
            let replies = c.get("reply_count").and_then(|v| v.as_u64()).map(|n| n.to_string()).unwrap_or_default();
            let id = csv_escape(c.get("id").and_then(|v| v.as_str()).unwrap_or(""));
            csv.push_str(&format!("{author},{text},{likes},{ts},{replies},{id}\n"));
        }
        fs::write(destination, csv).map_err(|e| e.to_string())?;
    }
    Ok(comments.len())
}

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn md_escape(s: &str) -> String {
    s.replace('|', "\\|").replace('\n', " ").replace('\r', "")
}

pub fn extract_url_from_import_line(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    // Support round-tripping "Title\thttps://..." lines exported with include_titles = true.
    if trimmed.contains('\t') {
        for part in trimmed.split('\t').rev() {
            let p = part.trim();
            if p.starts_with("http://") || p.starts_with("https://") {
                return Some(p.to_string());
            }
        }
    }
    Some(trimmed.to_string())
}

pub fn export_items_file(
    items: &[VideoItem],
    destination: &Path,
    include_titles: bool,
    fallback_format: &str,
) -> Result<(), String> {
    let ext = destination
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            let fb = fallback_format.trim().to_lowercase();
            if fb.is_empty() {
                "csv".to_string()
            } else {
                fb
            }
        });
    match ext.as_str() {
        "json" => {
            let text = serde_json::to_string_pretty(items).map_err(|e| e.to_string())?;
            fs::write(destination, text).map_err(|e| e.to_string())
        }
        "txt" => {
            let lines: Vec<String> = items
                .iter()
                .map(|r| {
                    if include_titles {
                        let clean_title = r
                            .title
                            .replace(['\t', '\r', '\n'], " ")
                            .split_whitespace()
                            .collect::<Vec<_>>()
                            .join(" ");
                        format!("{clean_title}\t{}", r.url)
                    } else {
                        r.url.clone()
                    }
                })
                .collect();
            let content = if lines.is_empty() {
                String::new()
            } else {
                format!("{}\n", lines.join("\n"))
            };
            fs::write(destination, content).map_err(|e| e.to_string())
        }
        "md" | "markdown" => {
            let mut out = String::from("| Title | Channel | Views | URL |\n|---|---|---:|---|\n");
            for r in items {
                let views = r.views.map(|v| v.to_string()).unwrap_or_default();
                out.push_str(&format!(
                    "| {} | {} | {} | {} |\n",
                    md_escape(&r.title),
                    md_escape(&r.channel),
                    views,
                    md_escape(&r.url)
                ));
            }
            fs::write(destination, out).map_err(|e| e.to_string())
        }
        _ => {
            let mut csv = String::from("\u{feff}index,video_id,title,url,channel,views,likes,duration,upload_date,filesize_approx,media_type\n");
            for r in items {
                csv.push_str(&format!(
                    "{},{},{},{},{},{},{},{},{},{},{}\n",
                    r.index,
                    csv_escape(&r.video_id),
                    csv_escape(&r.title),
                    csv_escape(&r.url),
                    csv_escape(&r.channel),
                    r.views.map(|v| v.to_string()).unwrap_or_default(),
                    r.likes.map(|v| v.to_string()).unwrap_or_default(),
                    r.duration.map(|v| v.to_string()).unwrap_or_default(),
                    csv_escape(r.upload_date.as_deref().unwrap_or("")),
                    r.filesize_approx.map(|v| v.to_string()).unwrap_or_default(),
                    csv_escape(&r.media_type),
                ));
            }
            fs::write(destination, csv).map_err(|e| e.to_string())
        }
    }
}

pub async fn save_hd_thumbnail_file(
    video_id: &str,
    fallback_url: Option<&str>,
    destination: &Path,
) -> Result<(), String> {
    let mut candidates = Vec::new();
    if video_id.len() == 11 {
        candidates.push(format!("https://i.ytimg.com/vi/{video_id}/maxresdefault.jpg"));
        candidates.push(format!("https://i.ytimg.com/vi/{video_id}/sddefault.jpg"));
        candidates.push(format!("https://i.ytimg.com/vi/{video_id}/hqdefault.jpg"));
    }
    if let Some(u) = fallback_url {
        if !u.is_empty() {
            candidates.push(u.to_string());
        }
    }
    let client = reqwest::Client::builder()
        .user_agent("YouTube-Swiss-Knife/2.0")
        .build()
        .map_err(|e| e.to_string())?;
    let mut last_err = "No thumbnail URL available".to_string();
    for url in candidates {
        match client.get(&url).send().await {
            Ok(resp) if resp.status().is_success() => {
                if let Ok(bytes) = resp.bytes().await {
                    if !bytes.is_empty() {
                        fs::write(destination, &bytes).map_err(|e| e.to_string())?;
                        return Ok(());
                    }
                }
            }
            Ok(resp) => last_err = format!("HTTP {}", resp.status().as_u16()),
            Err(e) => last_err = e.to_string(),
        }
    }
    Err(format!("Failed to save thumbnail: {last_err}"))
}

pub fn kill_process_tree(pid: u32) {
    #[cfg(windows)]
    {
        let mut cmd = std::process::Command::new("taskkill");
        cmd.args(["/PID", &pid.to_string(), "/T", "/F"]);
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(crate::tools::CREATE_NO_WINDOW);
        let _ = cmd.output();
    }
    #[cfg(not(windows))]
    {
        let _ = std::process::Command::new("kill")
            .args(["-9", &pid.to_string()])
            .output();
    }
}

pub fn resolve_ffmpeg_bin(bin_dir: &Path) -> Option<PathBuf> {
    find_ffmpeg_dir(bin_dir).map(|d| d.join(if cfg!(windows) { "ffmpeg.exe" } else { "ffmpeg" }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_normalize_input_search_and_urls() {
        assert_eq!(normalize_input("Dr. Mike", None).unwrap(), "ytsearch15:Dr. Mike");
        assert_eq!(normalize_input("python 3.14", Some(40)).unwrap(), "ytsearch40:python 3.14");
        assert_eq!(normalize_input("youtube.com/@mkbhd", None).unwrap(), "https://youtube.com/@mkbhd");
        assert_eq!(normalize_input("https://youtu.be/dQw4w9WgXcQ", None).unwrap(), "https://youtu.be/dQw4w9WgXcQ");
    }

    #[test]
    fn test_vtt_cleaning_and_srt() {
        let sample = "WEBVTT\nKind: captions\n\n00:00:01.000 --> 00:00:03.500\nTom &amp; Jerry&#39;s <00:00:02.000><c>show</c> &gt; all\n";
        assert_eq!(vtt_to_clean_text(sample), "Tom & Jerry's show > all");
        let srt = vtt_to_srt(sample);
        assert!(!srt.contains("<00:"));
        assert!(!srt.contains("<c>"));
        assert!(srt.contains("00:00:01,000 --> 00:00:03,500"));
        assert!(srt.contains("Tom & Jerry's show > all"));
    }

    #[test]
    fn test_vtt_rolling_caption_dedup() {
        let sample = "\
WEBVTT

00:00:01.000 --> 00:00:02.000
Welcome back

00:00:02.000 --> 00:00:03.000
Welcome back to the channel
today we are going to

00:00:03.000 --> 00:00:04.000
today we are going to build a fast app
";
        let cleaned = vtt_to_clean_text(sample);
        assert_eq!(cleaned.matches("Welcome back").count(), 1);
        assert_eq!(cleaned.matches("today we are going to").count(), 1);
        assert!(cleaned.contains("build a fast app"));
    }

    #[test]
    fn test_export_txt_with_and_without_titles_and_roundtrip() {
        let items = vec![
            VideoItem {
                index: 1,
                video_id: "abc12345678".to_string(),
                title: "Hello\tWorld\nTitle".to_string(),
                url: "https://www.youtube.com/watch?v=abc12345678".to_string(),
                channel: "Chan".to_string(),
                views: Some(1234),
                likes: None,
                duration: Some(90),
                upload_date: Some("20261201".to_string()),
                filesize_approx: None,
                thumbnail_url: None,
                description: None,
                media_type: "video".to_string(),
            },
        ];
        let tmp_dir = std::env::temp_dir().join(format!("ytswk-exp-test-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&tmp_dir).unwrap();

        let no_titles = tmp_dir.join("urls_only.txt");
        export_items_file(&items, &no_titles, false, "txt").unwrap();
        let raw_no = fs::read_to_string(&no_titles).unwrap();
        assert_eq!(raw_no, "https://www.youtube.com/watch?v=abc12345678\n");
        assert!(!raw_no.contains("Hello"));

        let with_titles = tmp_dir.join("with_titles.txt");
        export_items_file(&items, &with_titles, true, "txt").unwrap();
        let raw_yes = fs::read_to_string(&with_titles).unwrap();
        assert_eq!(
            raw_yes,
            "Hello World Title\thttps://www.youtube.com/watch?v=abc12345678\n"
        );
        assert_eq!(
            extract_url_from_import_line(raw_yes.trim()).as_deref(),
            Some("https://www.youtube.com/watch?v=abc12345678")
        );

        let no_ext = tmp_dir.join("export_no_ext");
        export_items_file(&items, &no_ext, false, "txt").unwrap();
        assert_eq!(
            fs::read_to_string(&no_ext).unwrap(),
            "https://www.youtube.com/watch?v=abc12345678\n"
        );

        let _ = fs::remove_dir_all(&tmp_dir);
    }
}
