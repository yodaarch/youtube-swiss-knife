from pathlib import Path
from dataclasses import asdict
from datetime import datetime, timezone
import json
import os
import queue
import subprocess
import threading
import time
import uuid
from .bootstrap import ensure_media_tools, get_ffmpeg_dir
from .errors import strip_ansi
from .models import DownloadJob
from .storage import QueueDatabase

class TaskCancelled(Exception): pass

def download_one(item, output_dir: str, quality="1080", progress=None, cancel_event=None, resume_event=None, settings=None, clip_start=None, clip_end=None, format_ext="mp4", data_dir=None):
    import yt_dlp
    out=Path(output_dir); out.mkdir(parents=True,exist_ok=True); ffmpeg=get_ffmpeg_dir()
    if not ffmpeg:
        try: ffmpeg=ensure_media_tools()
        except Exception: ffmpeg=None
    if (clip_start is not None or format_ext.lower()=="gif") and not ffmpeg:
        raise RuntimeError("This clip or GIF operation needs ffmpeg and ffprobe. Install them, then retry.")
    fmt=f"bestvideo[height<={quality}]+bestaudio/best[height<={quality}][ext=mp4]/best[height<={quality}]/best" if ffmpeg else f"best[height<={quality}][ext=mp4]/best[height<={quality}]/best"
    template=getattr(settings,"filename_template",None) or "%(title)s [%(id)s].%(ext)s"
    if Path(template).name!=template or "/" in template or "\\" in template:template="%(title)s [%(id)s].%(ext)s"
    opts={"format":fmt,"outtmpl":str(out/template),"noplaylist":True,"quiet":True,"no_warnings":False,"merge_output_format":"mp4/mkv" if ffmpeg else None}
    if ffmpeg: opts["ffmpeg_location"]=ffmpeg
    else: opts.pop("merge_output_format",None)
    if settings:
        opts["retries"]=max(0,int(settings.retries)); opts["fragment_retries"]=max(0,int(settings.retries))
        opts["concurrent_fragment_downloads"]=max(1,min(16,int(settings.concurrent_fragments)))
        if settings.proxy_url.strip():opts["proxy"]=settings.proxy_url.strip()
        if settings.cookie_source=="file":
            cookie=Path(settings.cookie_file_path).expanduser()
            if not cookie.is_file():raise RuntimeError("The selected cookies.txt file does not exist.")
            opts["cookiefile"]=str(cookie)
        elif settings.cookie_source in {"chrome","firefox","edge","brave"}:
            opts["cookiesfrombrowser"]=(settings.cookie_source,None,None,None)
        if settings.use_download_archive and data_dir:
            archive=Path(data_dir)/"archive.txt"; archive.parent.mkdir(parents=True,exist_ok=True); opts["download_archive"]=str(archive)
        categories=set(settings.sponsorblock_categories or ["sponsor"])
        if settings.sponsorblock_mode=="remove":opts["sponsorblock_remove"]=categories
        elif settings.sponsorblock_mode=="mark":opts["sponsorblock_mark"]=categories
        opts["addchapters"]=bool(settings.embed_chapters); opts["split_chapters"]=bool(settings.split_chapters)
        opts["addmetadata"]=bool(settings.embed_metadata); opts["writethumbnail"]=bool(settings.embed_thumbnail); opts["embedthumbnail"]=bool(settings.embed_thumbnail)
        if settings.embed_subtitles:opts.update(writesubtitles=True,writeautomaticsub=True,embedsubtitles=True,subtitleslangs=settings.preferred_sub_langs or ["en","fr","ar"])
        language=(settings.preferred_audio_lang or "default").strip()
        if language.lower()!="default":opts["format_sort"]=[f"lang:{language}"]
    if not ffmpeg:
        for key in ("addmetadata","embedthumbnail","embedsubtitles","split_chapters","sponsorblock_remove","sponsorblock_mark"):
            opts.pop(key,None)
        opts["writethumbnail"]=False; opts["writesubtitles"]=False; opts["writeautomaticsub"]=False
    if clip_start is not None and clip_end is not None:
        from yt_dlp.utils import download_range_func
        opts["download_ranges"]=download_range_func(None,[(float(clip_start),float(clip_end))]); opts["force_keyframes_at_cuts"]=True
    if progress or cancel_event or resume_event:
        def hook(data):
            if cancel_event and cancel_event.is_set(): raise TaskCancelled("Download cancelled")
            if resume_event:
                while not resume_event.is_set():
                    if cancel_event and cancel_event.is_set(): raise TaskCancelled("Download cancelled")
                    resume_event.wait(.2)
            if progress: progress(data)
        opts["progress_hooks"]=[hook]
    started=time.time(); code=yt_dlp.YoutubeDL(opts).download([item.url])
    if code: raise RuntimeError("yt-dlp returned a failure code")
    video_id=str(getattr(item,"video_id","") or "")
    candidates=[p for p in out.iterdir() if p.is_file() and video_id and f"[{video_id}]" in p.name and not p.name.endswith((".part",".ytdl"))]
    if not candidates:candidates=[p for p in out.iterdir() if p.is_file() and p.suffix.lower() in {".mp4",".mkv",".webm",".mov"} and p.stat().st_mtime>=started and not p.name.endswith((".part",".ytdl"))]
    downloaded=max(candidates,key=lambda p:p.stat().st_mtime) if candidates else None
    if format_ext.lower()=="gif":
        if not downloaded:raise RuntimeError("The downloaded video file could not be located for GIF conversion.")
        ffmpeg_bin=Path(ffmpeg)/("ffmpeg.exe" if os.name=="nt" else "ffmpeg"); gif=downloaded.with_suffix(".gif")
        args=[str(ffmpeg_bin),"-y","-i",str(downloaded),"-filter_complex","fps=12,scale=640:-1:flags=lanczos,split[s0][s1];[s0]palettegen=stats_mode=diff[p];[s1][p]paletteuse=dither=bayer","-loop","0",str(gif)]
        flags=subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0
        proc=subprocess.run(args,capture_output=True,text=True,creationflags=flags,timeout=600)
        if proc.returncode or not gif.exists():raise RuntimeError((proc.stderr or "ffmpeg could not create the GIF")[-1000:])
        return str(gif)
    return str(downloaded if downloaded else out)

class DownloadQueue:
    """Persistent worker queue. Workers never interact with the UI."""
    def __init__(self, root, events: queue.Queue, max_workers=2, settings=None):
        self.root=Path(root); self.events=events; self.db=QueueDatabase(root); self.pending=queue.Queue(); self.controls={}; self.active=set(); self.lock=threading.RLock(); self.condition=threading.Condition(self.lock); self.closed=False; self.settings=settings
        self.worker_count=max(1,min(3,int(max_workers))); self.max_workers=self.worker_count; self.active_count=0; self.threads=[]
        for stored in self.db.list(("queued","downloading","paused")):
            stored["status"]="queued"; self.db.upsert(stored); self._control(stored["job_id"]); self.pending.put(stored)
        for n in range(self.worker_count):
            self._start_worker(n+1)
    def _start_worker(self,n):
        thread=threading.Thread(target=self._worker,name=f"download-worker-{n}",daemon=True); thread.start(); self.threads.append(thread)
    def resize(self, workers):
        workers=max(1,min(3,int(workers)))
        with self.condition:
            self.max_workers=workers
            while len(self.threads)<workers:self._start_worker(len(self.threads)+1)
            self.condition.notify_all()
    def set_settings(self,settings):self.settings=settings
    def enqueue(self, items, output_dir, quality="1080", clip_start=None, clip_end=None, format_ext="mp4"):
        jobs=[]
        for item in items:
            job=DownloadJob(job_id=uuid.uuid4().hex,video_id=str(getattr(item,"video_id","") or ""),title=str(getattr(item,"title","Untitled") or "Untitled"),url=str(item.url),output_dir=str(output_dir),quality=str(quality),clip_start=clip_start,clip_end=clip_end,format_ext=format_ext,created_at=datetime.now(timezone.utc).isoformat())
            payload=asdict(job); self._control(job.job_id); self._save(payload); self.pending.put(payload); jobs.append(job.job_id)
        return jobs
    def _save(self, job):
        self.db.upsert(job); self.events.put({"type":"queue_update",**job})
    def _control(self, job_id):
        with self.lock:
            if job_id not in self.controls: self.controls[job_id]=(threading.Event(),threading.Event())
            cancel,resume=self.controls[job_id]; resume.set(); return cancel,resume
    def pause(self, job_id):
        with self.lock:
            ctl=self.controls.get(job_id)
            if not ctl:return
            ctl[1].clear()
        job=self._get(job_id)
        if job and job["status"] in ("downloading","queued"): job["status"]="paused"; self._save(job)
    def resume(self, job_id):
        with self.lock:
            ctl=self.controls.get(job_id)
            if ctl:ctl[1].set()
        job=self._get(job_id)
        if job and job["status"]=="paused":job["status"]="downloading"; self._save(job)
    def cancel(self, job_id):
        with self.lock:
            ctl=self.controls.get(job_id)
            if ctl:ctl[0].set(); ctl[1].set()
        job=self._get(job_id)
        if job and job["status"] in ("queued","paused") and job_id not in self.active:
            job["status"]="cancelled"; job["completed_at"]=datetime.now(timezone.utc).isoformat(); self._save(job)
    def retry(self, job_id):
        old=self._get(job_id)
        if not old or old["status"] not in ("failed","cancelled"):return None
        new=dict(old); new.update(job_id=uuid.uuid4().hex,status="queued",progress=0.0,error_code=None,error_message=None,filepath=None,completed_at=None,created_at=datetime.now(timezone.utc).isoformat())
        self._control(new["job_id"]); self._save(new); self.pending.put(new); return new["job_id"]
    def _get(self, job_id):
        return next((job for job in self.db.list() if job["job_id"]==job_id),None)
    def list_jobs(self):return self.db.list()
    def _worker(self):
        while not self.closed:
            try: job=self.pending.get(timeout=.25)
            except queue.Empty:continue
            acquired=False
            try:
                cancel,resume=self._control(job["job_id"])
                with self.lock:self.active.add(job["job_id"])
                if cancel.is_set():job["status"]="cancelled"; self._finish(job); continue
                while not resume.is_set() and not cancel.is_set():
                    job["status"]="paused"; self._save(job); resume.wait(.2)
                if cancel.is_set():job["status"]="cancelled"; self._finish(job); continue
                with self.condition:
                    while self.active_count>=self.max_workers and not cancel.is_set() and not self.closed:self.condition.wait(.2)
                    if cancel.is_set():job["status"]="cancelled"; self._finish(job); continue
                    self.active_count+=1; acquired=True
                with self.lock:
                    job["status"]="downloading" if resume.is_set() else "paused"; self._save(job)
                if job["status"]=="paused":
                    while not resume.is_set() and not cancel.is_set():resume.wait(.2)
                    if cancel.is_set():job["status"]="cancelled"; self._finish(job); continue
                proxy=type("DownloadTarget",(),{"url":job["url"],"video_id":job["video_id"],"title":job["title"]})()
                def update(data):
                    status=data.get("status"); job["status"]="processing" if status=="finished" else "downloading"
                    raw=str(data.get("_percent_str","")).strip().rstrip("% ")
                    try:job["progress"]=float(raw) if raw else job.get("progress",0.0)
                    except ValueError:pass
                    job["speed"]=str(data.get("_speed_str","") or ""); job["eta"]=str(data.get("_eta_str","") or "")
                    self._save(job)
                result=download_one(proxy,job["output_dir"],job.get("quality") or "1080",progress=update,cancel_event=cancel,resume_event=resume,settings=self.settings,clip_start=job.get("clip_start"),clip_end=job.get("clip_end"),format_ext=job.get("format_ext") or "mp4",data_dir=self.root/"data")
                job["status"]="completed"; job["progress"]=100.0; job["filepath"]=result; job["completed_at"]=datetime.now(timezone.utc).isoformat(); self._finish(job)
            except TaskCancelled:
                job["status"]="cancelled"; job["error_message"]="Download cancelled"; job["completed_at"]=datetime.now(timezone.utc).isoformat(); self._finish(job)
            except Exception as exc:
                job["status"]="failed"; job["error_message"]=strip_ansi(str(exc)); job["error_code"]=type(exc).__name__; job["completed_at"]=datetime.now(timezone.utc).isoformat(); self._finish(job)
            finally:
                with self.condition:
                    if acquired:self.active_count-=1
                    self.condition.notify_all()
                with self.lock:self.active.discard(job["job_id"])
                self.pending.task_done()
    def _finish(self,job):self._save(job)
    def close(self):
        self.closed=True
        with self.condition:self.condition.notify_all()
