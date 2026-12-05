import json
import sqlite3
import shutil
from contextlib import contextmanager
from pathlib import Path
from .models import AppSettings

class JsonStore:
    def __init__(self, root: str | Path):
        self.root=Path(root); self.data=self.root/"data"; self.data.mkdir(parents=True, exist_ok=True)
        self.settings_path=self.data/"settings.json"; self.bookmarks_path=self.data/"bookmarks.json"
    def _read(self, path, fallback):
        try: return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError): return fallback
    def load_settings(self) -> AppSettings:
        data=self._read(self.settings_path,{})
        return AppSettings(**{k:v for k,v in data.items() if k in AppSettings.__dataclass_fields__})
    def save_settings(self, settings: AppSettings | dict):
        data=settings.__dict__ if isinstance(settings, AppSettings) else settings
        self._atomic_json(self.settings_path,data)
    def migrate_bookmarks(self, legacy_root: str | Path | None=None):
        legacy=Path(legacy_root or self.root)/"yt_explorer_bookmarks.json"
        if legacy.exists() and not self.bookmarks_path.exists(): shutil.copy2(legacy,self.bookmarks_path)
        return self._read(self.bookmarks_path, [])
    def save_bookmarks(self, bookmarks): self._atomic_json(self.bookmarks_path,bookmarks)
    @staticmethod
    def _atomic_json(path, value):
        path.parent.mkdir(parents=True,exist_ok=True); temp=path.with_suffix(path.suffix+".tmp")
        temp.write_text(json.dumps(value,ensure_ascii=False,indent=2),encoding="utf-8"); temp.replace(path)

class QueueDatabase:
    """Small SQLite journal for resumable queue/history state."""
    def __init__(self, root: str | Path):
        self.path=Path(root)/"data"/"history.db"; self.path.parent.mkdir(parents=True,exist_ok=True)
        with self._connect() as db:
            db.execute("CREATE TABLE IF NOT EXISTS download_jobs (job_id TEXT PRIMARY KEY, status TEXT NOT NULL, payload TEXT NOT NULL, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP)")
    @contextmanager
    def _connect(self):
        db=sqlite3.connect(self.path,timeout=15); db.row_factory=sqlite3.Row
        try:
            yield db
            db.commit()
        except Exception:
            db.rollback(); raise
        finally:db.close()
    def upsert(self, job):
        payload=json.dumps(job,ensure_ascii=False)
        with self._connect() as db: db.execute("INSERT INTO download_jobs(job_id,status,payload,updated_at) VALUES(?,?,?,CURRENT_TIMESTAMP) ON CONFLICT(job_id) DO UPDATE SET status=excluded.status,payload=excluded.payload,updated_at=CURRENT_TIMESTAMP",(job["job_id"],job["status"],payload))
    def list(self, statuses=None):
        with self._connect() as db:
            if statuses:
                marks=",".join("?" for _ in statuses); rows=db.execute(f"SELECT payload FROM download_jobs WHERE status IN ({marks}) ORDER BY updated_at DESC",tuple(statuses)).fetchall()
            else: rows=db.execute("SELECT payload FROM download_jobs ORDER BY updated_at DESC").fetchall()
        return [json.loads(row["payload"]) for row in rows]
    def delete_statuses(self, statuses):
        if not statuses: return
        marks=",".join("?" for _ in statuses)
        with self._connect() as db:
            db.execute(f"DELETE FROM download_jobs WHERE status IN ({marks})", tuple(statuses))
