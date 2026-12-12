use crate::models::{AppSettings, DownloadJob, VideoItem};
use crate::storage::Storage;
use crate::tools::{configure_hidden_cmd, find_ffmpeg_dir, find_ytdlp};
use crate::ytdlp::{apply_network_args, kill_process_tree, resolve_ffmpeg_bin, strip_ansi};
use chrono::Utc;
use std::collections::HashMap;
use std::fs;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command;
use tokio::sync::{Mutex, RwLock, Semaphore};

#[derive(Clone)]
pub struct DownloadManager {
    storage: Storage,
    jobs: Arc<RwLock<Vec<DownloadJob>>>,
    running_pids: Arc<Mutex<HashMap<String, u32>>>,
    cancelled_ids: Arc<Mutex<HashMap<String, bool>>>,
    semaphore: Arc<RwLock<Arc<Semaphore>>>,
}

impl DownloadManager {
    pub fn new(storage: Storage, max_workers: usize) -> Self {
        let mut loaded = storage.load_history();
        for job in &mut loaded {
            if matches!(job.status.as_str(), "downloading" | "processing" | "queued") {
                job.status = "cancelled".to_string();
                job.error_message = Some("Interrupted by previous app close".to_string());
            }
        }
        let _ = storage.save_history(&loaded);
        Self {
            storage,
            jobs: Arc::new(RwLock::new(loaded)),
            running_pids: Arc::new(Mutex::new(HashMap::new())),
            cancelled_ids: Arc::new(Mutex::new(HashMap::new())),
            semaphore: Arc::new(RwLock::new(Arc::new(Semaphore::new(max_workers.clamp(1, 4))))),
        }
    }

    pub async fn resize(&self, max_workers: usize) {
        let mut guard = self.semaphore.write().await;
        *guard = Arc::new(Semaphore::new(max_workers.clamp(1, 4)));
    }

    pub async fn list_jobs(&self) -> Vec<DownloadJob> {
        self.jobs.read().await.clone()
    }

    async fn persist_and_emit(&self, app: &AppHandle, job: &DownloadJob, persist: bool) {
        {
            let mut guard = self.jobs.write().await;
            if let Some(slot) = guard.iter_mut().find(|j| j.job_id == job.job_id) {
                *slot = job.clone();
            } else {
                guard.insert(0, job.clone());
            }
            if persist {
                let _ = self.storage.save_history(&guard);
            }
        }
        let _ = app.emit("queue-update", job);
    }

    pub async fn enqueue(
        &self,
        app: AppHandle,
        items: Vec<VideoItem>,
        preset: String,
        format_id: Option<String>,
        clip_start: Option<f64>,
        clip_end: Option<f64>,
        settings: AppSettings,
    ) -> Vec<DownloadJob> {
        let out_dir = if settings.default_download_dir.trim().is_empty() {
            AppSettings::default().default_download_dir
        } else {
            settings.default_download_dir.trim().to_string()
        };
        let mut created = Vec::new();
        for item in items {
            let job = DownloadJob {
                job_id: uuid::Uuid::new_v4().to_string(),
                video_id: item.video_id,
                title: item.title,
                url: item.url,
                output_dir: out_dir.clone(),
                preset: preset.clone(),
                format_id: format_id.clone(),
                clip_start,
                clip_end,
                status: "queued".to_string(),
                progress: 0.0,
                speed: String::new(),
                eta: String::new(),
                filepath: None,
                error_message: None,
                created_at: Utc::now().to_rfc3339(),
                completed_at: None,
            };
            self.persist_and_emit(&app, &job, true).await;
            created.push(job.clone());
            self.spawn_job(app.clone(), job, settings.clone());
        }
        created
    }

    pub async fn retry(&self, app: AppHandle, job_id: &str, settings: AppSettings) -> Result<DownloadJob, String> {
        let old = self
            .jobs
            .read()
            .await
            .iter()
            .find(|j| j.job_id == job_id)
            .cloned()
            .ok_or_else(|| "Job not found".to_string())?;
        let out_dir = if settings.default_download_dir.trim().is_empty() {
            old.output_dir.clone()
        } else {
            settings.default_download_dir.trim().to_string()
        };
        let new_job = DownloadJob {
            job_id: uuid::Uuid::new_v4().to_string(),
            output_dir: out_dir,
            status: "queued".to_string(),
            progress: 0.0,
            speed: String::new(),
            eta: String::new(),
            filepath: None,
            error_message: None,
            created_at: Utc::now().to_rfc3339(),
            completed_at: None,
            ..old
        };
        self.persist_and_emit(&app, &new_job, true).await;
        self.spawn_job(app, new_job.clone(), settings);
        Ok(new_job)
    }

    pub async fn cancel(&self, app: &AppHandle, job_id: &str) {
        self.cancelled_ids.lock().await.insert(job_id.to_string(), true);
        if let Some(pid) = self.running_pids.lock().await.remove(job_id) {
            kill_process_tree(pid);
        }
        let maybe_job = {
            let guard = self.jobs.read().await;
            guard.iter().find(|j| j.job_id == job_id).cloned()
        };
        if let Some(mut job) = maybe_job {
            if matches!(job.status.as_str(), "queued" | "downloading" | "processing") {
                job.status = "cancelled".to_string();
                job.speed.clear();
                job.eta.clear();
                job.error_message = Some("Cancelled by user".to_string());
                job.completed_at = Some(Utc::now().to_rfc3339());
                self.persist_and_emit(app, &job, true).await;
            }
        }
    }

    pub async fn cancel_all(&self, app: &AppHandle) -> usize {
        let now = Utc::now().to_rfc3339();
        let mut updated_jobs = Vec::new();
        {
            let mut guard = self.jobs.write().await;
            for job in guard.iter_mut() {
                if matches!(job.status.as_str(), "queued" | "downloading" | "processing") {
                    job.status = "cancelled".to_string();
                    job.speed.clear();
                    job.eta.clear();
                    job.error_message = Some("Cancelled by user".to_string());
                    job.completed_at = Some(now.clone());
                    updated_jobs.push(job.clone());
                }
            }
            if !updated_jobs.is_empty() {
                let _ = self.storage.save_history(&guard);
            }
        }
        {
            let mut cancelled = self.cancelled_ids.lock().await;
            for job in &updated_jobs {
                cancelled.insert(job.job_id.clone(), true);
            }
        }
        let pids: Vec<u32> = {
            let mut running = self.running_pids.lock().await;
            running.drain().map(|(_, pid)| pid).collect()
        };
        for pid in pids {
            kill_process_tree(pid);
        }
        for job in &updated_jobs {
            let _ = app.emit("queue-update", job);
        }
        updated_jobs.len()
    }

    /// Removes finished jobs from history (optionally deleting their files). Returns (removed, deleted_files).
    pub async fn remove_jobs(&self, job_ids: &[String], delete_files: bool) -> Result<(usize, usize), String> {
        let ids: std::collections::HashSet<&str> = job_ids.iter().map(|s| s.as_str()).collect();
        let mut removed = 0usize;
        let mut deleted = 0usize;
        let mut errors: Vec<String> = Vec::new();
        {
            let mut guard = self.jobs.write().await;
            guard.retain(|j| {
                if !ids.contains(j.job_id.as_str())
                    || matches!(j.status.as_str(), "queued" | "downloading" | "processing")
                {
                    return true;
                }
                if delete_files {
                    if let Some(fp) = j.filepath.as_deref().filter(|p| !p.trim().is_empty()) {
                        match fs::remove_file(fp) {
                            Ok(()) => deleted += 1,
                            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                            Err(e) => {
                                errors.push(format!("{}: {e}", j.title));
                                return true;
                            }
                        }
                    }
                }
                removed += 1;
                false
            });
            let _ = self.storage.save_history(&guard);
        }
        if removed == 0 && !errors.is_empty() {
            return Err(errors.remove(0));
        }
        Ok((removed, deleted))
    }

    pub async fn clear_history(&self, app: &AppHandle) {
        {
            let mut guard = self.jobs.write().await;
            guard.retain(|j| matches!(j.status.as_str(), "queued" | "downloading" | "processing"));
            let _ = self.storage.save_history(&guard);
        }
        let _ = app.emit("queue-cleared", true);
    }

    fn spawn_job(&self, app: AppHandle, mut job: DownloadJob, settings: AppSettings) {
        let manager = self.clone();
        tokio::spawn(async move {
            let sem = manager.semaphore.read().await.clone();
            let _permit = match sem.acquire_owned().await {
                Ok(p) => p,
                Err(_) => return,
            };

            if manager.cancelled_ids.lock().await.contains_key(&job.job_id) {
                manager.cancelled_ids.lock().await.remove(&job.job_id);
                return;
            }

            job.status = "downloading".to_string();
            manager.persist_and_emit(&app, &job, true).await;

            match manager.run_download(&app, &mut job, &settings).await {
                Ok(DownloadOutcome::Completed(path)) => {
                    job.status = "completed".to_string();
                    job.progress = 100.0;
                    job.speed.clear();
                    job.eta.clear();
                    job.filepath = path;
                    job.completed_at = Some(Utc::now().to_rfc3339());
                }
                Ok(DownloadOutcome::Skipped) => {
                    job.status = "skipped".to_string();
                    job.progress = 100.0;
                    job.speed.clear();
                    job.eta.clear();
                    job.error_message = Some("Already in download archive".to_string());
                    job.completed_at = Some(Utc::now().to_rfc3339());
                }
                Err(err) => {
                    if manager.cancelled_ids.lock().await.remove(&job.job_id).is_some() {
                        job.status = "cancelled".to_string();
                        job.error_message = Some("Cancelled by user".to_string());
                    } else {
                        job.status = "failed".to_string();
                        job.error_message = Some(err);
                    }
                    job.speed.clear();
                    job.eta.clear();
                    job.completed_at = Some(Utc::now().to_rfc3339());
                }
            }
            manager.running_pids.lock().await.remove(&job.job_id);
            manager.cancelled_ids.lock().await.remove(&job.job_id);
            manager.persist_and_emit(&app, &job, true).await;
        });
    }

    async fn run_download(
        &self,
        app: &AppHandle,
        job: &mut DownloadJob,
        settings: &AppSettings,
    ) -> Result<DownloadOutcome, String> {
        let exe = find_ytdlp(&self.storage.bin_dir)
            .ok_or_else(|| "yt-dlp not found. Click Verify / Repair first.".to_string())?;
        let ffmpeg_dir = find_ffmpeg_dir(&self.storage.bin_dir);
        let is_gif = job.preset == "Clip to GIF";
        let is_clip = job.clip_start.is_some() && job.clip_end.is_some();
        let is_audio = matches!(
            job.preset.as_str(),
            "MP3 320k" | "M4A (AAC)" | "Opus" | "FLAC (Lossless)"
        );

        if (is_gif || is_clip || is_audio) && ffmpeg_dir.is_none() {
            return Err("This format or clip operation requires ffmpeg and ffprobe.".to_string());
        }

        let out_dir = if job.output_dir.trim().is_empty() {
            PathBuf::from(AppSettings::default().default_download_dir)
        } else {
            PathBuf::from(job.output_dir.trim())
        };
        fs::create_dir_all(&out_dir).map_err(|e| e.to_string())?;

        let temp_gif_dir = if is_gif {
            let td = std::env::temp_dir().join(format!("ytswk-gif-{}", job.job_id));
            fs::create_dir_all(&td).map_err(|e| e.to_string())?;
            Some(td)
        } else {
            None
        };
        let work_dir = temp_gif_dir.as_deref().unwrap_or(&out_dir);

        let template = {
            let t = settings.filename_template.trim();
            if t.is_empty() || t.contains('/') || t.contains('\\') {
                "%(title)s [%(id)s].%(ext)s"
            } else {
                t
            }
        };

        let mut args = vec![
            "--no-playlist".to_string(),
            "--newline".to_string(),
            "--progress-template".to_string(),
            "download:YSK_PROG|%(progress._percent_str)s|%(progress._speed_str)s|%(progress._eta_str)s".to_string(),
            "--print".to_string(),
            "after_move:YSK_FILE|%(filepath)s".to_string(),
            "-o".to_string(),
            work_dir.join(template).to_string_lossy().to_string(),
            "--concurrent-fragments".to_string(),
            settings.concurrent_fragments.clamp(1, 16).to_string(),
        ];

        if let Some(ref ff) = ffmpeg_dir {
            args.push("--ffmpeg-location".to_string());
            args.push(ff.to_string_lossy().to_string());
        }

        apply_network_args(&mut args, settings)?;

        let rate = settings.rate_limit.trim();
        if !rate.is_empty() {
            args.push("--limit-rate".to_string());
            args.push(rate.to_string());
        }

        if settings.use_download_archive && !is_clip && !is_gif {
            args.push("--download-archive".to_string());
            args.push(self.storage.archive_path().to_string_lossy().to_string());
        }

        // Format & Preset Selection
        if let Some(ref fid) = job.format_id {
            args.push("-f".to_string());
            args.push(if fid.contains('+') {
                fid.clone()
            } else {
                format!("{fid}+bestaudio/{fid}")
            });
            if ffmpeg_dir.is_some() {
                args.push("--merge-output-format".to_string());
                args.push("mp4/mkv".to_string());
            }
        } else if is_audio {
            let (audio_fmt, quality) = match job.preset.as_str() {
                "MP3 320k" => ("mp3", "320K"),
                "M4A (AAC)" => ("m4a", "0"),
                "Opus" => ("opus", "0"),
                "FLAC (Lossless)" => ("flac", "0"),
                _ => ("mp3", "0"),
            };
            args.push("-f".to_string());
            args.push("bestaudio/best".to_string());
            args.push("-x".to_string());
            args.push("--audio-format".to_string());
            args.push(audio_fmt.to_string());
            args.push("--audio-quality".to_string());
            args.push(quality.to_string());
        } else {
            let height = match job.preset.as_str() {
                "Best Available (4K)" => "2160",
                "1080p MP4" => "1080",
                "720p MP4" | "Clip to GIF" => "720",
                "Compact 480p" => "480",
                _ => "1080",
            };
            args.push("-f".to_string());
            if ffmpeg_dir.is_some() {
                args.push(format!(
                    "bestvideo[height<={height}]+bestaudio/best[height<={height}][ext=mp4]/best[height<={height}]/best"
                ));
                args.push("--merge-output-format".to_string());
                args.push("mp4/mkv".to_string());
            } else {
                args.push(format!(
                    "best[height<={height}][ext=mp4]/best[height<={height}]/best"
                ));
            }
        }

        // Preferred audio language
        let alang = settings.preferred_audio_lang.trim();
        if !alang.is_empty() && !alang.eq_ignore_ascii_case("default") {
            args.push("-S".to_string());
            args.push(format!("lang:{alang}"));
        }

        // Post-processing flags (skip for GIF)
        if ffmpeg_dir.is_some() && !is_gif {
            let cats = if settings.sponsorblock_categories.is_empty() {
                "sponsor".to_string()
            } else {
                settings.sponsorblock_categories.join(",")
            };
            match settings.sponsorblock_mode.as_str() {
                "remove" => {
                    args.push("--sponsorblock-remove".to_string());
                    args.push(cats);
                }
                "mark" => {
                    args.push("--sponsorblock-mark".to_string());
                    args.push(cats);
                }
                _ => {}
            }
            if settings.embed_chapters && !is_audio {
                args.push("--embed-chapters".to_string());
            }
            if settings.split_chapters && !is_audio {
                args.push("--split-chapters".to_string());
            }
            if settings.embed_metadata {
                args.push("--embed-metadata".to_string());
            }
            if settings.embed_thumbnail {
                args.push("--embed-thumbnail".to_string());
            }
            if settings.embed_subtitles && !is_audio {
                let sub_langs = if settings.preferred_sub_langs.is_empty() {
                    "en,fr,ar".to_string()
                } else {
                    settings.preferred_sub_langs.join(",")
                };
                args.push("--write-subs".to_string());
                args.push("--write-auto-subs".to_string());
                args.push("--embed-subs".to_string());
                args.push("--sub-langs".to_string());
                args.push(sub_langs);
            }
        }

        if let (Some(start), Some(end)) = (job.clip_start, job.clip_end) {
            args.push("--download-sections".to_string());
            args.push(format!("*{start:.2}-{end:.2}"));
            args.push("--force-keyframes-at-cuts".to_string());
        }

        args.push(job.url.clone());

        let mut cmd = Command::new(&exe);
        cmd.args(&args)
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        configure_hidden_cmd(&mut cmd);

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start yt-dlp: {e}"))?;
        if let Some(pid) = child.id() {
            if self.cancelled_ids.lock().await.contains_key(&job.job_id) {
                kill_process_tree(pid);
                return Err("Cancelled by user".to_string());
            }
            self.running_pids.lock().await.insert(job.job_id.clone(), pid);
        }

        let stdout = child.stdout.take().ok_or("Missing stdout")?;
        let stderr = child.stderr.take().ok_or("Missing stderr")?;
        let mut out_lines = BufReader::new(stdout).lines();
        let mut err_lines = BufReader::new(stderr).lines();

        let err_task = tokio::spawn(async move {
            let mut buf = Vec::new();
            while let Ok(Some(line)) = err_lines.next_line().await {
                let clean = strip_ansi(&line).trim().to_string();
                if !clean.is_empty() {
                    buf.push(clean);
                }
            }
            buf
        });

        let mut final_file: Option<String> = None;
        let mut archive_skipped = false;
        let mut last_emit = std::time::Instant::now() - std::time::Duration::from_secs(1);

        while let Ok(Some(line)) = out_lines.next_line().await {
            let clean = strip_ansi(&line).trim().to_string();
            if clean.contains("has already been recorded in the archive") {
                archive_skipped = true;
            } else if let Some(rest) = clean.strip_prefix("YSK_FILE|") {
                let candidate = rest.trim();
                if !candidate.is_empty() {
                    final_file = Some(candidate.to_string());
                }
            } else if let Some(rest) = clean.strip_prefix("YSK_PROG|") {
                let parts: Vec<&str> = rest.split('|').collect();
                if parts.len() >= 3 {
                    let pct_str = parts[0].trim().trim_end_matches('%');
                    if let Ok(pct) = pct_str.parse::<f64>() {
                        job.progress = pct.clamp(0.0, 100.0);
                    }
                    job.speed = parts[1].trim().replace("NA", "");
                    job.eta = parts[2].trim().replace("NA", "");
                    if job.progress >= 99.9 {
                        job.status = "processing".to_string();
                    }
                    if last_emit.elapsed().as_millis() >= 180 {
                        last_emit = std::time::Instant::now();
                        self.persist_and_emit(app, job, false).await;
                    }
                }
            }
        }

        let status = child.wait().await.map_err(|e| e.to_string())?;
        let errs = err_task.await.unwrap_or_default();

        if !status.success() {
            if let Some(td) = temp_gif_dir {
                let _ = fs::remove_dir_all(td);
            }
            let detail = errs.join("\n");
            return Err(if detail.is_empty() {
                "Download failed.".to_string()
            } else {
                detail
            });
        }

        if archive_skipped && final_file.is_none() {
            if let Some(td) = temp_gif_dir {
                let _ = fs::remove_dir_all(td);
            }
            return Ok(DownloadOutcome::Skipped);
        }

        if is_gif {
            let src_path = final_file
                .as_ref()
                .map(PathBuf::from)
                .filter(|p| p.is_file())
                .or_else(|| {
                    fs::read_dir(work_dir)
                        .ok()?
                        .filter_map(|e| e.ok().map(|x| x.path()))
                        .find(|p| p.is_file())
                })
                .ok_or_else(|| "Could not find intermediate video for GIF conversion.".to_string())?;
            let ffmpeg_bin = resolve_ffmpeg_bin(&self.storage.bin_dir)
                .ok_or_else(|| "ffmpeg binary not found.".to_string())?;
            let stem = src_path
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("clip");
            let gif_path = out_dir.join(format!("{stem}.gif"));

            job.status = "processing".to_string();
            self.persist_and_emit(app, job, false).await;

            let mut ff_cmd = Command::new(&ffmpeg_bin);
            ff_cmd.args([
                "-y",
                "-i",
                &src_path.to_string_lossy(),
                "-filter_complex",
                "fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer",
                "-loop",
                "0",
                &gif_path.to_string_lossy(),
            ]);
            configure_hidden_cmd(&mut ff_cmd);
            let ff_out = ff_cmd.output().await.map_err(|e| e.to_string())?;
            if let Some(td) = temp_gif_dir {
                let _ = fs::remove_dir_all(td);
            }
            if !ff_out.status.success() || !gif_path.is_file() {
                return Err(String::from_utf8_lossy(&ff_out.stderr)
                    .chars()
                    .rev()
                    .take(600)
                    .collect::<String>()
                    .chars()
                    .rev()
                    .collect());
            }
            return Ok(DownloadOutcome::Completed(Some(
                gif_path.to_string_lossy().to_string(),
            )));
        }

        Ok(DownloadOutcome::Completed(final_file))
    }
}

enum DownloadOutcome {
    Completed(Option<String>),
    Skipped,
}
