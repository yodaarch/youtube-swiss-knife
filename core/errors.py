import re

ANSI_RE = re.compile(r"\x1b\[[0-?]*[ -/]*[@-~]")
def strip_ansi(value: str) -> str:
    return ANSI_RE.sub("", str(value or ""))

def classify_error(raw: str) -> dict:
    text=strip_ansi(raw); low=text.lower()
    if "requested format is not available" in low or "signature" in low or "sabr" in low:
        return {"title":"Video format unavailable", "message":"The site changed its video checks. Update yt-dlp and verify the JavaScript runtime.", "action":"Update Engine Now", "technical":text}
    if "not a bot" in low or "age-restricted" in low or "members-only" in low or "private video" in low:
        return {"title":"Sign-in required", "message":"This video requires an authenticated account.", "action":"Open Cookie Settings", "technical":text}
    if "ffmpeg" in low or "merging of multiple formats" in low:
        return {"title":"Media tools unavailable", "message":"Install or verify ffmpeg and ffprobe, then retry.", "action":"Install ffmpeg Silently", "technical":text}
    if "403" in low or "timed out" in low or "temporary failure" in low or "name or service not known" in low:
        return {"title":"Connection failed", "message":"Check the network connection or proxy, then retry.", "action":"Retry Job", "technical":text}
    return {"title":"Could not complete request", "message":"Review the technical details and try again.", "action":"Retry Job", "technical":text}
