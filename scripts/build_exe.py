"""Build a Windows GUI executable. Install PyInstaller separately when needed."""
from __future__ import annotations

import os
import importlib.util
import shutil
import subprocess
import sys
import tempfile
from datetime import datetime
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    if not shutil.which("pyinstaller") and not _module_exists("PyInstaller"):
        print("PyInstaller is not installed. Install it with: python -m pip install pyinstaller")
        return 2
    separator = ";" if os.name == "nt" else ":"
    command = [sys.executable, "-m", "PyInstaller", "--noconfirm", "--windowed", "--onedir", "--name", "YouTube Swiss Knife", "--hidden-import", "_tkinter", "--add-data", f"{ROOT / 'locales'}{separator}locales"]
    for module in ("yt_dlp", "yt_dlp_ejs", "customtkinter", "PIL"):
        if importlib.util.find_spec(module): command.extend(["--collect-all", module])
    command.append(str(ROOT / "run.pyw"))
    scratch_parent = ROOT / "build"
    scratch_parent.mkdir(parents=True, exist_ok=True)
    output_dir = ROOT / "dist" / ("package-" + datetime.now().strftime("%Y%m%d-%H%M%S"))
    output_dir.parent.mkdir(parents=True, exist_ok=True)
    command.extend(["--distpath", str(output_dir)])
    with tempfile.TemporaryDirectory(prefix="tcl-build-", dir=scratch_parent) as scratch:
        env = os.environ.copy()
        _prepare_tcl_runtime(Path(scratch), env)
        command.extend(["--workpath", str(Path(scratch) / "pyinstaller-work")])
        result = subprocess.run(command, cwd=ROOT, env=env, check=False)
    if result.returncode == 0:
        print(f"Built app folder: {output_dir / 'YouTube Swiss Knife'}")
    return result.returncode


def _module_exists(name: str) -> bool:
    from importlib.util import find_spec
    return find_spec(name) is not None


def _prepare_tcl_runtime(destination: Path, env: dict[str, str]) -> None:
    """Expose Python 3.14+'s zipped Tcl/Tk libraries to PyInstaller's hook."""
    source = Path(sys.prefix) / "tcl"
    if not source.is_dir():
        return
    specs = (
        ("libtcl*.zip", "tcl_library", "tcl", "TCL_LIBRARY"),
        ("libtk*.zip", "tk_library", "tk", "TK_LIBRARY"),
    )
    extracted: dict[str, Path] = {}
    for pattern, prefix, folder, variable in specs:
        matches = sorted(source.glob(pattern))
        if not matches:
            return
        archive = matches[-1]
        target = destination / folder
        target.mkdir(parents=True, exist_ok=True)
        with ZipFile(archive) as package:
            for member in package.namelist():
                if not member.startswith(prefix + "/"):
                    continue
                relative = Path(member[len(prefix) + 1:])
                if ".." in relative.parts or not relative.parts:
                    continue
                output = target / relative
                if member.endswith("/"):
                    output.mkdir(parents=True, exist_ok=True)
                else:
                    output.parent.mkdir(parents=True, exist_ok=True)
                    output.write_bytes(package.read(member))
        extracted[variable] = target
    if (extracted.get("TCL_LIBRARY", Path()) / "init.tcl").is_file():
        env["TCL_LIBRARY"] = str(extracted["TCL_LIBRARY"])
    if (extracted.get("TK_LIBRARY", Path()) / "tk.tcl").is_file():
        env["TK_LIBRARY"] = str(extracted["TK_LIBRARY"])


if __name__ == "__main__":
    raise SystemExit(main())
