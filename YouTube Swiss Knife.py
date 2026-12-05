"""Python-file launcher for the packaged desktop app."""
from pathlib import Path
import subprocess


APP_DIR = Path.home() / "OneDrive" / "Desktop" / "diverse_tools" / "YouTube Swiss Knife"
EXECUTABLE = APP_DIR / "YouTube Swiss Knife.exe"

if not EXECUTABLE.is_file():
    raise SystemExit(f"YouTube Swiss Knife was not found here:\n{EXECUTABLE}")

subprocess.Popen([str(EXECUTABLE)], cwd=APP_DIR, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
