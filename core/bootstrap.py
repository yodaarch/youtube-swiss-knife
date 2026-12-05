from dataclasses import dataclass, field
import importlib
import importlib.util
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
from config import BIN_DIR, DATA_DIR, REQUIRED_PACKAGES, ROOT, UPDATE_CHECK_TTL

@dataclass
class BootstrapReport:
    status: str = "up_to_date"
    ffmpeg_ready: bool = False
    deno_ready: bool = False
    warnings: list[str] = field(default_factory=list)

def _valid(path):
    return bool(path and Path(path).is_file() and Path(path).stat().st_size > 0)

def get_ffmpeg_dir():
    local={"ffmpeg":BIN_DIR/"ffmpeg.exe","ffprobe":BIN_DIR/"ffprobe.exe"} if os.name=="nt" else {"ffmpeg":BIN_DIR/"ffmpeg","ffprobe":BIN_DIR/"ffprobe"}
    if all(_valid(p) for p in local.values()): return str(BIN_DIR)
    paths=[shutil.which("ffmpeg"),shutil.which("ffprobe")]
    if all(paths):
        dirs={str(Path(p).resolve().parent) for p in paths}
        if len(dirs)==1: return dirs.pop()
    return None

def ensure_media_tools(progress=None):
    found=get_ffmpeg_dir()
    if found:
        os.environ["PATH"]=found+os.pathsep+os.environ.get("PATH","")
        return found
    if os.name!="nt": return None
    BIN_DIR.mkdir(parents=True,exist_ok=True); url="https://github.com/yt-dlp/FFmpeg-Builds/releases/latest/download/ffmpeg-master-latest-win64-gpl.zip"
    archive=None
    try:
        req=urllib.request.Request(url,headers={"User-Agent":"YouTube-Swiss-Knife"})
        with urllib.request.urlopen(req,timeout=45) as response:
            length=int(response.headers.get("Content-Length") or 0)
            fd,archive=tempfile.mkstemp(suffix=".zip"); os.close(fd); received=0
            with open(archive,"wb") as out:
                while True:
                    chunk=response.read(256*1024)
                    if not chunk: break
                    out.write(chunk); received+=len(chunk)
                    if progress: progress(received,length)
        with zipfile.ZipFile(archive) as zf:
            for name in ("ffmpeg.exe","ffprobe.exe"):
                member=next((n for n in zf.namelist() if n.lower().endswith("/bin/"+name)),None)
                if not member: raise RuntimeError(f"{name} was missing from the ffmpeg package")
                temp=BIN_DIR/(name+".tmp")
                with zf.open(member) as src,open(temp,"wb") as dst: shutil.copyfileobj(src,dst)
                temp.replace(BIN_DIR/name)
        found=get_ffmpeg_dir()
        if found: os.environ["PATH"]=found+os.pathsep+os.environ.get("PATH","")
        return found
    finally:
        if archive and os.path.exists(archive): os.unlink(archive)

def _check_packages():
    missing=[]; broken=[]
    for module,package in REQUIRED_PACKAGES.items():
        try: spec=importlib.util.find_spec(module)
        except (ImportError,ValueError): spec=None
        if spec is None: missing.append((module,package)); continue
        try: importlib.import_module(module)
        except Exception: broken.append((module,package))
    if sys.version_info >= (3,11):
        try: ejs=importlib.util.find_spec("yt_dlp_ejs")
        except (ImportError,ValueError): ejs=None
        if ejs is None and not any(m=="yt_dlp" for m,_ in broken): broken.append(("yt_dlp","yt-dlp[default,deno]"))
    return missing,broken

def get_engine_version():
    try: return importlib.import_module("yt_dlp").version.__version__
    except Exception: return "unavailable"

def _pip(packages, upgrade=False):
    flags=subprocess.CREATE_NO_WINDOW if os.name=="nt" else 0
    cmd=[sys.executable,"-m","pip","install","--quiet","--disable-pip-version-check"]
    if upgrade: cmd.append("--upgrade")
    proc=subprocess.run(cmd+packages,capture_output=True,text=True,timeout=240,creationflags=flags)
    if proc.returncode: raise RuntimeError((proc.stderr or proc.stdout or "pip failed")[-1800:])

def bootstrap(progress=None, force_update=False):
    DATA_DIR.mkdir(parents=True,exist_ok=True); BIN_DIR.mkdir(parents=True,exist_ok=True)
    report=BootstrapReport(); missing,broken=_check_packages()
    try:
        if getattr(sys,"frozen",False):
            if missing or broken:
                names=", ".join(module for module,_package in missing+broken)
                raise RuntimeError(f"This app package is missing required components ({names}). Rebuild or reinstall YouTube Swiss Knife.")
            report.status="up_to_date"
        elif missing or broken:
            pkgs=list(dict.fromkeys(p for _,p in missing+broken))
            try: _pip(pkgs)
            except Exception:
                fallback=[p.replace(",deno","") for p in pkgs]
                _pip(fallback)
            importlib.invalidate_caches()
            for mod in REQUIRED_PACKAGES: importlib.import_module(mod)
            if sys.version_info >= (3,11): importlib.import_module("yt_dlp_ejs")
            report.status="installed"
        else:
            stamp=DATA_DIR/".last_update_check"; due=force_update or not stamp.exists() or time.time()-stamp.stat().st_mtime>=UPDATE_CHECK_TTL
            if due:
                try:
                    _pip(["yt-dlp[default,deno]","customtkinter","pillow"],upgrade=True)
                    stamp.touch(); report.status="updated"
                except Exception as err:
                    report.status="offline"; report.warnings.append(f"Package update check failed: {err}")
    except Exception as err:
        try:
            for mod in ("yt_dlp","customtkinter","PIL"): importlib.import_module(mod)
            report.status="offline"; report.warnings.append(f"Some dependencies could not be repaired: {err}")
        except Exception: raise RuntimeError(f"Required Python packages are unavailable: {err}") from err
    report.deno_ready=bool(shutil.which("deno") or shutil.which("node"))
    try: report.ffmpeg_ready=bool(ensure_media_tools(progress))
    except Exception as err: report.warnings.append(f"ffmpeg could not be installed: {err}")
    if not report.ffmpeg_ready and not any("ffmpeg" in w.lower() for w in report.warnings): report.warnings.append("ffmpeg and ffprobe were not found; media merging is unavailable.")
    return report
