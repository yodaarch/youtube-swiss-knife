import queue
import re
import tempfile
import threading
from pathlib import Path
from .models import ChannelInfo, VideoItem
from .urls import detect_url_kind, extract_video_id, normalize_input
from .subtitles import vtt_to_clean_text, vtt_to_srt
from .urls import clean_base_url

class TaskCancelled(Exception): pass

class LiveLogger:
    def __init__(self, events: queue.Queue, stop_event: threading.Event): self.events=events; self.stop_event=stop_event; self.errors=[]
    def debug(self,msg):
        if self.stop_event.is_set(): raise TaskCancelled()
        value=str(msg).strip()
        if value.startswith("["): self.events.put({"type":"log","message":value})
    info=debug
    def warning(self,msg):
        if self.stop_event.is_set(): raise TaskCancelled()
    def error(self,msg): self.errors.append(re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]","",str(msg)).strip())

def _route_content_tab(url,tab):
    from urllib.parse import urlsplit,urlunsplit
    p=urlsplit(url); host=(p.hostname or "").lower()
    if not (host=="youtube.com" or host.endswith(".youtube.com")) or tab in (None,"All"):return url
    if p.path=="/watch" or p.path.startswith(("/shorts/","/live/")):return url
    suffix={"Videos":"/videos","Shorts":"/shorts","Live":"/streams"}.get(tab)
    if not suffix:return url
    base=clean_base_url(url)
    return base.rstrip("/")+suffix

def fetch(url: str, limit: int | None=None, deep=False, stop_event=None, progress=None, content_tab="All"):
    import yt_dlp
    stop_event=stop_event or threading.Event(); normalized=_route_content_tab(normalize_input(url),content_tab); logger=LiveLogger(queue.Queue(),stop_event)
    opts={"extract_flat":not deep,"skip_download":True,"quiet":True,"no_warnings":False,"logger":logger,"ignoreerrors":True,"playlistend":limit}
    if limit is None: opts.pop("playlistend")
    if progress: opts["progress_hooks"]=[progress]
    with yt_dlp.YoutubeDL(opts) as ydl: info=ydl.extract_info(normalized,download=False)
    if stop_event.is_set(): raise TaskCancelled()
    if not info: return ChannelInfo(url=normalized,source_kind=detect_url_kind(normalized)),[],logger.errors
    entries=info.get("entries") or [info]; items=[]
    for entry in entries:
        if not entry: continue
        webpage=entry.get("webpage_url") or entry.get("url") or ""
        vid=str(entry.get("id") or "")
        if "youtube" in (info.get("extractor_key","").lower()+entry.get("extractor_key","").lower()) and vid: webpage=f"https://www.youtube.com/watch?v={vid}"
        if not webpage and vid: webpage=normalized.rstrip("/")+"/"+vid
        items.append(VideoItem(index=len(items)+1,video_id=vid,title=entry.get("title") or "Untitled",url=webpage,channel=entry.get("channel") or entry.get("uploader") or info.get("channel") or info.get("uploader") or "",views=entry.get("view_count"),likes=entry.get("like_count"),duration=entry.get("duration"),upload_date=entry.get("upload_date"),filesize_approx=entry.get("filesize_approx"),thumbnail_url=entry.get("thumbnail"),media_type="stream" if entry.get("is_live") else "video"))
        if stop_event.is_set(): break
    channel=ChannelInfo(name=info.get("channel") or info.get("uploader") or info.get("title") or "",url=info.get("webpage_url") or normalized,subscribers=info.get("channel_follower_count"),description=info.get("description") or "",source_kind=detect_url_kind(normalized))
    return channel,items,logger.errors

def fetch_many(urls, limit=None, deep=False, stop_event=None, progress=None, content_tab="All"):
    stop_event=stop_event or threading.Event(); videos=[]; sources=[]; errors=[]
    for source in urls:
        if stop_event.is_set():raise TaskCancelled()
        try:
            channel,items,problems=fetch(source,limit=limit,deep=deep,stop_event=stop_event,progress=progress,content_tab=content_tab)
            sources.append(channel); errors.extend(problems)
            for item in items:item.index=len(videos)+1; videos.append(item)
        except TaskCancelled:raise
        except Exception as exc:errors.append(f"{source}: {exc}")
    return sources,videos,errors

def extract_transcript(url: str, destination: str, fmt="txt", languages=None, stop_event=None):
    """Fetch subtitles off-thread and write cleaned text or SRT output."""
    import yt_dlp
    stop_event=stop_event or threading.Event()
    if stop_event.is_set(): raise TaskCancelled()
    target=Path(destination); target.parent.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="ytswk-captions-") as temp:
        def hook(_data):
            if stop_event.is_set(): raise TaskCancelled()
        opts={"skip_download":True,"writesubtitles":True,"writeautomaticsub":True,"subtitleslangs":languages or ["en","fr","ar","es"],"subtitlesformat":"vtt/best","outtmpl":str(Path(temp)/"%(title)s [%(id)s].%(ext)s"),"quiet":True,"no_warnings":True,"progress_hooks":[hook],"ignoreerrors":False}
        with yt_dlp.YoutubeDL(opts) as ydl: code=ydl.download([normalize_input(url)])
        if stop_event.is_set(): raise TaskCancelled()
        if code: raise RuntimeError(f"Subtitle extraction failed (yt-dlp code {code}).")
        sources=list(Path(temp).glob("*.vtt"))
        if not sources: raise RuntimeError("No subtitles are available for this video in the selected languages.")
        raw=sources[0].read_text(encoding="utf-8",errors="replace")
        output=vtt_to_srt(raw) if fmt.lower()=="srt" else vtt_to_clean_text(raw)+"\n"
        temp_target=target.with_suffix(target.suffix+".tmp"); temp_target.write_text(output,encoding="utf-8"); temp_target.replace(target)
    return str(target)

def export_transcripts(items,folder,fmt="txt",languages=None,stop_event=None,progress=None):
    root=Path(folder); root.mkdir(parents=True,exist_ok=True); successes=[]; failures=[]; stop_event=stop_event or threading.Event()
    for index,item in enumerate(items,1):
        if stop_event.is_set():raise TaskCancelled()
        safe=re.sub(r"[^\w.-]+","_",item.video_id or item.title).strip("._")[:100] or f"video_{index}"
        try:successes.append(extract_transcript(item.url,root/f"{safe}.{fmt}",fmt=fmt,languages=languages,stop_event=stop_event))
        except TaskCancelled:raise
        except Exception as exc:failures.append({"video_id":item.video_id,"title":item.title,"error":str(exc)})
        if progress:progress(index,len(items))
    return successes,failures

def fetch_comments(url,max_comments=100,stop_event=None):
    import yt_dlp
    stop_event=stop_event or threading.Event(); limit=max(1,min(10_000,int(max_comments)))
    opts={"skip_download":True,"getcomments":True,"max_comments":limit,"quiet":True,"no_warnings":True,"ignoreerrors":False}
    with yt_dlp.YoutubeDL(opts) as ydl:info=ydl.extract_info(normalize_input(url),download=False)
    if stop_event.is_set():raise TaskCancelled()
    return (info or {}).get("comments") or []
