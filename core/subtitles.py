import html
import re

_TAG_RE = re.compile(r"<[^>]+>")


def _clean_cue_line(line: str) -> str:
    return html.unescape(_TAG_RE.sub("", line)).strip()


def vtt_to_clean_text(content: str) -> str:
    lines=[]; seen=""; note=False
    for raw in content.splitlines():
        line=raw.strip()
        if line.startswith("NOTE"):
            note=True; continue
        if note:
            if not line: note=False
            continue
        if not line or line.startswith(("WEBVTT", "Kind:", "Language:", "STYLE", "REGION")) or "-->" in line or line.isdigit(): continue
        clean=_clean_cue_line(line)
        if clean and clean != seen: lines.append(clean); seen=clean
    return "\n".join(lines)

def _srt_time(value: str) -> str:
    value=value.split()[0].replace(",", ".")
    match=re.fullmatch(r"(?:(\d+):)?(\d{1,2}):(\d{1,2})\.(\d{1,3})", value)
    if match:
        h,m,s,ms=match.groups()
    else:
        short=re.fullmatch(r"(\d{1,2}):(\d{1,2})\.(\d{1,3})", value)
        if not short: return value.replace(".", ",")
        h="0"; m,s,ms=short.groups()
    ms=(ms or "0").ljust(3,"0")[:3]
    return f"{int(h or 0):02}:{int(m):02}:{int(s):02},{ms}"

def vtt_to_srt(content: str) -> str:
    out=[]; cue=[]; start=None; count=0; note=False
    def flush():
        nonlocal count
        if start and cue:
            count+=1; out.extend((str(count), start, *cue, ""))
    for raw in content.splitlines():
        line=raw.strip()
        if line.startswith("NOTE"):
            flush(); cue.clear(); start=None; note=True; continue
        if note:
            if not line: note=False
            continue
        if not line:
            flush(); cue.clear(); start=None; continue
        if line.startswith(("WEBVTT", "Kind:", "Language:", "STYLE", "REGION")): continue
        if "-->" in line:
            flush(); cue=[]; times=line.split("-->",1); start=f"{_srt_time(times[0].strip())} --> {_srt_time(times[1].strip())}"
        elif start is not None:
            clean=_clean_cue_line(line)
            if clean: cue.append(clean)
    flush()
    return "\n".join(out).rstrip()+("\n" if out else "")
