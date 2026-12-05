import math
import re
from urllib.parse import parse_qs, urlsplit, urlunsplit

_VIDEO_ID = re.compile(r"(?:v=|/shorts/|/live/|youtu\.be/)([A-Za-z0-9_-]{11})")
_BARE_URL = re.compile(r"^(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}(?::\d+)?(?:/.*)?$")

def detect_url_kind(url: str) -> str:
    p = urlsplit(url.strip()); path = p.path.rstrip("/").lower(); query = parse_qs(p.query)
    if "list" in query and path == "/playlist": return "playlist"
    if (path == "/watch" and "v" in query) or (p.hostname or "").lower() == "youtu.be" or re.match(r"^/(?:shorts|live)/[^/]+", path): return "video"
    return "channel"

def normalize_youtube_url(raw_url: str) -> str:
    value = raw_url.strip()
    if not value: raise ValueError("Enter a YouTube URL.")
    if "://" not in value: value = "https://" + value
    p = urlsplit(value); host = (p.hostname or "").lower().rstrip(".")
    if p.scheme.lower() not in ("http", "https") or not (host == "youtu.be" or host == "youtube.com" or host.endswith(".youtube.com")):
        raise ValueError("Enter a valid youtube.com or youtu.be URL.")
    netloc = p.netloc.lower()
    return urlunsplit(("https", netloc, p.path, p.query, ""))

def normalize_input(raw: str, search_limit: int | None = None) -> str:
    value = raw.strip()
    if not value: raise ValueError("Enter a URL or search phrase.")
    if "://" not in value:
        if " " in value or not _BARE_URL.fullmatch(value):
            count = max(1, min(200, int(search_limit))) if search_limit else 15
            return f"ytsearch{count}:" + value
        candidate = "https://" + value
    else:
        candidate = value
    p = urlsplit(candidate)
    if p.scheme.lower() not in {"http", "https"} or not p.hostname: raise ValueError("Only http and https URLs are supported.")
    if (p.hostname or "").lower().endswith(("youtube.com", "youtu.be")):
        return normalize_youtube_url(value)
    return urlunsplit((p.scheme.lower(), p.netloc.lower(), p.path, p.query, ""))

def clean_base_url(url: str) -> str:
    p = urlsplit(url.strip()); path = p.path.rstrip("/")
    for suffix in ("/videos", "/shorts", "/streams", "/featured", "/playlists", "/about"):
        if path.lower().endswith(suffix): path = path[:-len(suffix)]; break
    return urlunsplit((p.scheme, p.netloc.lower(), path, "", ""))

def extract_video_id(url: str) -> str:
    match = _VIDEO_ID.search(url or "")
    return match.group(1) if match else ""

def parse_limit(value: str) -> int | None:
    value = value.strip()
    if not value: return None
    if not value.isdecimal() or int(value) <= 0: raise ValueError("Limit must be a positive whole number.")
    return int(value)

def parse_timestamp(value: str) -> float | None:
    value = value.strip()
    if not value: return None
    parts = value.split(":")
    try: nums = [float(part) for part in parts]
    except ValueError: return None
    if any(not math.isfinite(n) or n < 0 for n in nums): return None
    if len(nums) == 1: return nums[0]
    if len(nums) == 2 and nums[1] < 60: return nums[0]*60 + nums[1]
    if len(nums) == 3 and nums[1] < 60 and nums[2] < 60: return nums[0]*3600 + nums[1]*60 + nums[2]
    return None
