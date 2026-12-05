from dataclasses import asdict
from datetime import datetime, timezone
import os
from pathlib import Path
import queue
import subprocess
import tempfile
import threading
import time
import uuid
from .bootstrap import ensure_media_tools, get_ffmpeg_dir
from .errors import strip_ansi
from .fetcher import apply_network_options
from .models import DownloadJob
from .storage import QueueDatabase


class TaskCancelled(Exception):
    pass


class DownloadSkipped(Exception):
    pass


def build_postprocessors(settings, ffmpeg: str | None, is_gif: bool = False) -> list[dict]:
    """Build real yt-dlp postprocessor configs from AppSettings."""
    if not settings or not ffmpeg or is_gif:
        return []
    postprocessors: list[dict] = []
    sb_mode = (getattr(settings, "sponsorblock_mode", "off") or "off").lower()
    categories = {c.strip() for c in (getattr(settings, "sponsorblock_categories", None) or ["sponsor"]) if c.strip()} or {"sponsor"}

    if sb_mode in {"mark", "remove"}:
        postprocessors.append({
            "key": "SponsorBlock",
            "categories": categories,
            "api": "https://sponsor.ajay.app",
            "when": "after_filter",
        })

    if getattr(settings, "embed_subtitles", False):
        postprocessors.append({
            "key": "FFmpegEmbedSubtitle",
            "already_have_subtitle": False,
        })

    if sb_mode in {"mark", "remove"}:
        postprocessors.append({
            "key": "ModifyChapters",
            "remove_chapters_patterns": [],
            "remove_sponsor_segments": categories if sb_mode == "remove" else set(),
            "remove_ranges": [],
            "sponsorblock_chapter_title": "[SponsorBlock]: %(category_names)l",
            "force_keyframes": False,
        })

    add_chapters = bool(getattr(settings, "embed_chapters", False) or sb_mode == "mark")
    add_metadata = bool(getattr(settings, "embed_metadata", False))
    if add_chapters or add_metadata:
        postprocessors.append({
            "key": "FFmpegMetadata",
            "add_chapters": add_chapters,
            "add_metadata": add_metadata,
            "add_infojson": "if_exists",
        })

    if getattr(settings, "embed_thumbnail", False):
        postprocessors.append({
            "key": "EmbedThumbnail",
            "already_have_thumbnail": False,
        })

    if getattr(settings, "split_chapters", False):
        postprocessors.append({
            "key": "FFmpegSplitChapters",
            "force_keyframes": False,
        })

    return postprocessors


def _download_with_ytdlp(item, target_dir: Path, quality: str, ffmpeg: str | None, progress, cancel_event, resume_event, settings, clip_start, clip_end, is_gif: bool, data_dir):
    import yt_dlp

    is_clip = clip_start is not None and clip_end is not None
    fmt = (
        f"bestvideo[height<={quality}]+bestaudio/best[height<={quality}][ext=mp4]/best[height<={quality}]/best"
        if ffmpeg
        else f"best[height<={quality}][ext=mp4]/best[height<={quality}]/best"
    )
    template = getattr(settings, "filename_template", None) or "%(title)s [%(id)s].%(ext)s"
    if Path(template).name != template or "/" in template or "\\" in template:
        template = "%(title)s [%(id)s].%(ext)s"

    archive_skipped = False

    class _DownloadLogger:
        def debug(self, msg):
            nonlocal archive_skipped
            if cancel_event and cancel_event.is_set():
                raise TaskCancelled("Download cancelled")
            if "has already been recorded in the archive" in str(msg):
                archive_skipped = True

        info = debug

        def warning(self, msg):
            if cancel_event and cancel_event.is_set():
                raise TaskCancelled("Download cancelled")

        def error(self, _msg):
            pass

    opts = {
        "format": fmt,
        "outtmpl": str(target_dir / template),
        "noplaylist": True,
        "quiet": True,
        "no_warnings": False,
        "logger": _DownloadLogger(),
    }
    if ffmpeg:
        opts["ffmpeg_location"] = ffmpeg
        opts["merge_output_format"] = "mp4/mkv"

    if settings:
        apply_network_options(opts, settings)
        opts["concurrent_fragment_downloads"] = max(1, min(16, int(settings.concurrent_fragments)))
        if settings.use_download_archive and data_dir and not is_clip and not is_gif:
            archive = Path(data_dir) / "archive.txt"
            archive.parent.mkdir(parents=True, exist_ok=True)
            opts["download_archive"] = str(archive)
        if ffmpeg and not is_gif:
            if settings.embed_thumbnail:
                opts["writethumbnail"] = True
            if settings.embed_subtitles:
                opts.update(
                    writesubtitles=True,
                    writeautomaticsub=True,
                    subtitleslangs=settings.preferred_sub_langs or ["en", "fr", "ar"],
                )
        language = (settings.preferred_audio_lang or "default").strip()
        if language.lower() != "default":
            opts["format_sort"] = [f"lang:{language}"]

    postprocessors = build_postprocessors(settings, ffmpeg, is_gif=is_gif)
    if postprocessors:
        opts["postprocessors"] = postprocessors

    if is_clip:
        from yt_dlp.utils import download_range_func
        opts["download_ranges"] = download_range_func(None, [(float(clip_start), float(clip_end))])
        opts["force_keyframes_at_cuts"] = True

    recorded_files: list[Path] = []

    def progress_hook(data):
        if cancel_event and cancel_event.is_set():
            raise TaskCancelled("Download cancelled")
        if resume_event:
            while not resume_event.is_set():
                if cancel_event and cancel_event.is_set():
                    raise TaskCancelled("Download cancelled")
                resume_event.wait(0.2)
        if data.get("status") == "finished" and data.get("filename"):
            recorded_files.append(Path(data["filename"]))
        if progress:
            progress(data)

    def postprocessor_hook(data):
        if cancel_event and cancel_event.is_set():
            raise TaskCancelled("Download cancelled")
        if data.get("status") == "finished":
            info = data.get("info_dict") or {}
            fp = info.get("filepath") or info.get("_filename")
            if fp:
                recorded_files.append(Path(fp))

    opts["progress_hooks"] = [progress_hook]
    opts["postprocessor_hooks"] = [postprocessor_hook]

    started = time.time()
    with yt_dlp.YoutubeDL(opts) as ydl:
        code = ydl.download([item.url])
    if code:
        raise RuntimeError("yt-dlp returned a failure code")
    if archive_skipped and not recorded_files:
        raise DownloadSkipped("Already in download archive")

    # Prefer exact file paths reported by postprocessor/progress hooks
    for path in reversed(recorded_files):
        if path.is_file() and not path.name.endswith((".part", ".ytdl")):
            return path

    # Fallback lookup if hooks didn't emit a final merged path
    video_id = str(getattr(item, "video_id", "") or "")
    candidates = [
        p for p in target_dir.iterdir()
        if p.is_file() and video_id and f"[{video_id}]" in p.name and not p.name.endswith((".part", ".ytdl"))
    ]
    if not candidates:
        candidates = [
            p for p in target_dir.iterdir()
            if p.is_file()
            and p.suffix.lower() in {".mp4", ".mkv", ".webm", ".mov"}
            and p.stat().st_mtime >= started
            and not p.name.endswith((".part", ".ytdl"))
        ]
    return max(candidates, key=lambda p: p.stat().st_mtime) if candidates else None


def download_one(item, output_dir: str, quality="1080", progress=None, cancel_event=None, resume_event=None, settings=None, clip_start=None, clip_end=None, format_ext="mp4", data_dir=None):
    out = Path(output_dir)
    out.mkdir(parents=True, exist_ok=True)
    ffmpeg = get_ffmpeg_dir()
    if not ffmpeg:
        try:
            ffmpeg = ensure_media_tools()
        except Exception:
            ffmpeg = None

    is_gif = format_ext.lower() == "gif"
    if (clip_start is not None or is_gif) and not ffmpeg:
        raise RuntimeError("This clip or GIF operation needs ffmpeg and ffprobe. Install them, then retry.")

    if is_gif:
        with tempfile.TemporaryDirectory(prefix="ytswk-gif-") as temp:
            downloaded = _download_with_ytdlp(
                item, Path(temp), quality, ffmpeg, progress, cancel_event, resume_event, settings, clip_start, clip_end, True, data_dir
            )
            if not downloaded:
                raise RuntimeError("The downloaded video file could not be located for GIF conversion.")
            ffmpeg_bin = Path(ffmpeg) / ("ffmpeg.exe" if os.name == "nt" else "ffmpeg")
            gif = out / f"{downloaded.stem}.gif"
            args = [
                str(ffmpeg_bin), "-y", "-i", str(downloaded),
                "-filter_complex",
                "fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer",
                "-loop", "0", str(gif),
            ]
            flags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
            proc = subprocess.run(args, capture_output=True, text=True, creationflags=flags, timeout=600)
            if proc.returncode or not gif.exists():
                raise RuntimeError((proc.stderr or "ffmpeg could not create the GIF")[-1000:])
            return str(gif)

    downloaded = _download_with_ytdlp(
        item, out, quality, ffmpeg, progress, cancel_event, resume_event, settings, clip_start, clip_end, False, data_dir
    )
    return str(downloaded if downloaded else out)


class DownloadQueue:
    """Persistent worker queue. Workers never interact with the UI."""

    def __init__(self, root, events: queue.Queue, max_workers=2, settings=None):
        self.root = Path(root)
        self.events = events
        self.db = QueueDatabase(root)
        self.pending = queue.Queue()
        self.controls = {}
        self.active = set()
        self.lock = threading.RLock()
        self.condition = threading.Condition(self.lock)
        self.closed = False
        self.settings = settings
        self.worker_count = max(1, min(3, int(max_workers)))
        self.max_workers = self.worker_count
        self.active_count = 0
        self.threads = []
        for stored in self.db.list(("queued", "downloading", "paused", "processing")):
            stored["status"] = "queued"
            self.db.upsert(stored)
            self._control(stored["job_id"])
            self.pending.put(stored)
        for n in range(self.worker_count):
            self._start_worker(n + 1)

    def _start_worker(self, n):
        thread = threading.Thread(target=self._worker, name=f"download-worker-{n}", daemon=True)
        thread.start()
        self.threads.append(thread)

    def resize(self, workers):
        workers = max(1, min(3, int(workers)))
        with self.condition:
            self.max_workers = workers
            while len(self.threads) < workers:
                self._start_worker(len(self.threads) + 1)
            self.condition.notify_all()

    def set_settings(self, settings):
        self.settings = settings

    def enqueue(self, items, output_dir, quality="1080", clip_start=None, clip_end=None, format_ext="mp4"):
        jobs = []
        for item in items:
            job = DownloadJob(
                job_id=uuid.uuid4().hex,
                video_id=str(getattr(item, "video_id", "") or ""),
                title=str(getattr(item, "title", "Untitled") or "Untitled"),
                url=str(item.url),
                output_dir=str(output_dir),
                quality=str(quality),
                clip_start=clip_start,
                clip_end=clip_end,
                format_ext=format_ext,
                created_at=datetime.now(timezone.utc).isoformat(),
            )
            payload = asdict(job)
            self._control(job.job_id)
            self._save(payload)
            self.pending.put(payload)
            jobs.append(job.job_id)
        return jobs

    def _save(self, job, persist=True):
        if persist:
            self.db.upsert(job)
        self.events.put({"type": "queue_update", **job})

    def _control(self, job_id):
        with self.lock:
            if job_id not in self.controls:
                cancel, resume = threading.Event(), threading.Event()
                resume.set()
                self.controls[job_id] = (cancel, resume)
            return self.controls[job_id]

    def pause(self, job_id):
        with self.lock:
            ctl = self.controls.get(job_id)
            if not ctl:
                return
            ctl[1].clear()
        job = self._get(job_id)
        if job and job["status"] in ("downloading", "queued"):
            job["status"] = "paused"
            self._save(job)

    def resume(self, job_id):
        with self.lock:
            ctl = self.controls.get(job_id)
            if ctl:
                ctl[1].set()
            is_active = job_id in self.active
        job = self._get(job_id)
        if job and job["status"] == "paused":
            job["status"] = "downloading" if is_active else "queued"
            self._save(job)

    def cancel(self, job_id):
        with self.lock:
            ctl = self.controls.get(job_id)
            if ctl:
                ctl[0].set()
                ctl[1].set()
            is_active = job_id in self.active
            if not is_active:
                self.controls.pop(job_id, None)
        job = self._get(job_id)
        if job and job["status"] in ("queued", "paused") and not is_active:
            job["status"] = "cancelled"
            job["completed_at"] = datetime.now(timezone.utc).isoformat()
            self._save(job)

    def retry(self, job_id):
        old = self._get(job_id)
        if not old or old["status"] not in ("failed", "cancelled", "skipped"):
            return None
        new = dict(old)
        new.update(
            job_id=uuid.uuid4().hex,
            status="queued",
            progress=0.0,
            speed="",
            eta="",
            error_code=None,
            error_message=None,
            filepath=None,
            completed_at=None,
            created_at=datetime.now(timezone.utc).isoformat(),
        )
        self._control(new["job_id"])
        self._save(new)
        self.pending.put(new)
        return new["job_id"]

    def clear_history(self):
        self.db.delete_statuses(("completed", "failed", "cancelled", "skipped"))
        self.events.put({"type": "queue_cleared"})

    def _get(self, job_id):
        return next((job for job in self.db.list() if job["job_id"] == job_id), None)

    def list_jobs(self):
        return self.db.list()

    def _worker(self):
        while not self.closed:
            try:
                job = self.pending.get(timeout=0.25)
            except queue.Empty:
                continue
            acquired = False
            try:
                with self.lock:
                    ctl = self.controls.get(job["job_id"])
                    if ctl is None:
                        # Cancelled before pickup
                        continue
                    cancel, resume = ctl
                    self.active.add(job["job_id"])
                if cancel.is_set():
                    job["status"] = "cancelled"
                    job["completed_at"] = datetime.now(timezone.utc).isoformat()
                    self._finish(job)
                    continue
                if not resume.is_set():
                    job["status"] = "paused"
                    self._save(job)
                    while not resume.is_set() and not cancel.is_set() and not self.closed:
                        resume.wait(0.2)
                if cancel.is_set() or self.closed:
                    job["status"] = "cancelled"
                    job["completed_at"] = datetime.now(timezone.utc).isoformat()
                    self._finish(job)
                    continue
                with self.condition:
                    while self.active_count >= self.max_workers and not cancel.is_set() and not self.closed:
                        self.condition.wait(0.2)
                    if cancel.is_set() or self.closed:
                        job["status"] = "cancelled"
                        job["completed_at"] = datetime.now(timezone.utc).isoformat()
                        self._finish(job)
                        continue
                    self.active_count += 1
                    acquired = True
                if not resume.is_set():
                    job["status"] = "paused"
                    self._save(job)
                    while not resume.is_set() and not cancel.is_set() and not self.closed:
                        resume.wait(0.2)
                    if cancel.is_set() or self.closed:
                        job["status"] = "cancelled"
                        job["completed_at"] = datetime.now(timezone.utc).isoformat()
                        self._finish(job)
                        continue
                job["status"] = "downloading"
                self._save(job)

                proxy = type("DownloadTarget", (), {"url": job["url"], "video_id": job["video_id"], "title": job["title"]})()
                last_emit = 0.0
                last_persist = 0.0
                last_status = job["status"]

                def update(data):
                    nonlocal last_emit, last_persist, last_status
                    status = data.get("status")
                    new_status = "processing" if status == "finished" else "downloading"
                    job["status"] = new_status
                    raw = strip_ansi(str(data.get("_percent_str", ""))).strip().rstrip("% ")
                    try:
                        job["progress"] = float(raw) if raw else job.get("progress", 0.0)
                    except ValueError:
                        pass
                    job["speed"] = strip_ansi(str(data.get("_speed_str", "") or "")).strip()
                    job["eta"] = strip_ansi(str(data.get("_eta_str", "") or "")).strip()
                    now = time.monotonic()
                    status_changed = new_status != last_status
                    if status_changed or now - last_emit >= 0.25:
                        persist = status_changed or (now - last_persist >= 2.0)
                        self._save(job, persist=persist)
                        last_emit = now
                        last_status = new_status
                        if persist:
                            last_persist = now

                result = download_one(
                    proxy,
                    job["output_dir"],
                    job.get("quality") or "1080",
                    progress=update,
                    cancel_event=cancel,
                    resume_event=resume,
                    settings=self.settings,
                    clip_start=job.get("clip_start"),
                    clip_end=job.get("clip_end"),
                    format_ext=job.get("format_ext") or "mp4",
                    data_dir=self.root / "data",
                )
                job["status"] = "completed"
                job["progress"] = 100.0
                job["speed"] = ""
                job["eta"] = ""
                job["filepath"] = result
                job["completed_at"] = datetime.now(timezone.utc).isoformat()
                self._finish(job)
            except DownloadSkipped as exc:
                job["status"] = "skipped"
                job["progress"] = 100.0
                job["speed"] = ""
                job["eta"] = ""
                job["error_message"] = str(exc)
                job["completed_at"] = datetime.now(timezone.utc).isoformat()
                self._finish(job)
            except TaskCancelled:
                job["status"] = "cancelled"
                job["speed"] = ""
                job["eta"] = ""
                job["error_message"] = "Download cancelled"
                job["completed_at"] = datetime.now(timezone.utc).isoformat()
                self._finish(job)
            except Exception as exc:
                job["status"] = "failed"
                job["speed"] = ""
                job["eta"] = ""
                job["error_message"] = strip_ansi(str(exc))
                job["error_code"] = type(exc).__name__
                job["completed_at"] = datetime.now(timezone.utc).isoformat()
                self._finish(job)
            finally:
                with self.condition:
                    if acquired:
                        self.active_count -= 1
                    self.condition.notify_all()
                with self.lock:
                    self.active.discard(job["job_id"])
                    self.controls.pop(job["job_id"], None)
                self.pending.task_done()

    def _finish(self, job):
        self._save(job, persist=True)

    def close(self):
        self.closed = True
        with self.condition:
            self.condition.notify_all()
