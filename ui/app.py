import io
import os
import queue
import shutil
import subprocess
import tempfile
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
import urllib.request
import customtkinter as ctk
from PIL import Image, ImageTk
from config import LOCALE_DIR
from core.ai_summary import summarize_transcript
from core.analytics import summarize
from core.bootstrap import get_engine_version
from core.downloader import DownloadQueue
from core.errors import classify_error
from core.exporter import export_comments, export_items
from core.fetcher import TaskCancelled as FetchCancelled, export_transcripts, extract_transcript, fetch, fetch_comments, fetch_many
from core.i18n import Translator
from core.storage import JsonStore
from core.urls import normalize_input, parse_limit, parse_timestamp

PRESET_VALUES = ["1080p MP4", "Best Available", "Compact 480p", "Clip to GIF"]
LEGACY_PRESET_MAP = {"1080p": "1080p MP4", "best": "Best Available", "480p": "Compact 480p", "gif": "Clip to GIF"}
ACTIVE_STATUSES = {"queued", "downloading", "processing", "paused"}


class MainWindow(ctk.CTk):
    def __init__(self, report, root_dir, locale_dir=None):
        super().__init__()
        self.title("YouTube Swiss Knife")
        self.geometry("1220x720")
        self.minsize(980, 620)
        self.store = JsonStore(root_dir)
        self.bookmarks = self.store.migrate_bookmarks(Path(root_dir).parent)
        self.settings = self.store.load_settings()
        self.channel = None
        self.translator = Translator(locale_dir or LOCALE_DIR, self.settings.language)
        if isinstance(self.bookmarks, dict):
            self.bookmarks = [{"name": name, "url": url} for name, url in self.bookmarks.items()]
        if not Path(self.settings.default_download_dir).is_absolute():
            self.settings.default_download_dir = str(Path(root_dir) / self.settings.default_download_dir)
        self.items = []
        self.visible = []
        self.preview = None
        self.preview_token = 0
        self.events = queue.Queue()
        self.queue_window = None
        self.queue_tabs = None
        self.removed_stack = []
        self.fetch_stop = None
        self.download_queue = DownloadQueue(root_dir, self.events, self.settings.max_concurrent_downloads, settings=self.settings)
        self._jobs_cache = {job["job_id"]: job for job in self.download_queue.list_jobs()}
        ctk.set_appearance_mode({"dark": "Dark", "light": "Light", "system": "System"}.get(self.settings.theme, "Dark"))
        self._apply_theme()
        self.clipboard_last = ""
        self.quick_download_pending = False
        self._build(report)
        self.after(100, self._poll)
        self.after(1200, self._check_clipboard)

    def _build(self, report):
        self.grid_columnconfigure(0, weight=1)
        self.grid_rowconfigure(3, weight=1)
        head = ctk.CTkFrame(self, corner_radius=0)
        head.grid(row=0, column=0, sticky="ew")
        head.grid_columnconfigure(1, weight=1)
        self.brand_label = ctk.CTkLabel(head, text="YT SWISS KNIFE", font=("Segoe UI", 18, "bold"))
        self.brand_label.grid(row=0, column=0, padx=18, pady=14)
        self.url = ctk.CTkEntry(head, placeholder_text="Paste a channel, playlist, video URL, or search phrase")
        self.url.grid(row=0, column=1, sticky="ew", padx=8)
        self.url.bind("<Return>", lambda _e: self._fetch())
        self.fetch_button = ctk.CTkButton(head, text="Fetch", command=self._fetch, width=84)
        self.fetch_button.grid(row=0, column=2, padx=(6, 4))
        self.stop_button = ctk.CTkButton(head, text="Stop", command=self._stop_fetch, width=64, fg_color="#9e2a2b", hover_color="#ba3436", state="disabled")
        self.stop_button.grid(row=0, column=3, padx=(0, 8))
        pills = ctk.CTkFrame(head, fg_color="transparent")
        pills.grid(row=0, column=4, padx=10)
        ctk.CTkLabel(pills, text=f"yt-dlp  ●  {self._version()}", text_color="#67c587").pack(side="left", padx=5)
        ctk.CTkLabel(pills, text="JS  ●" if report.deno_ready else "JS  ○", text_color="#67c587" if report.deno_ready else "#d9a441").pack(side="left", padx=5)
        ctk.CTkLabel(pills, text="ffmpeg  ●" if report.ffmpeg_ready else "ffmpeg  ○", text_color="#67c587" if report.ffmpeg_ready else "#d9a441").pack(side="left", padx=5)
        self.repair_button = ctk.CTkButton(head, text="Verify / Repair", width=105, command=self._repair)
        self.repair_button.grid(row=0, column=5, padx=(0, 8))
        self.save_bookmark_button = ctk.CTkButton(head, text="★ Save", width=74, command=self._save_bookmark)
        self.save_bookmark_button.grid(row=0, column=6, padx=(0, 6))
        self.bookmarks_button = ctk.CTkButton(head, text="Bookmarks", width=90, command=self._open_bookmarks)
        self.bookmarks_button.grid(row=0, column=7, padx=(0, 6))
        self.settings_button = ctk.CTkButton(head, text="Settings", width=78, command=self._open_settings)
        self.settings_button.grid(row=0, column=8, padx=(0, 10))
        self.pro_mode = ctk.BooleanVar(value=self.settings.pro_mode)
        self.pro_switch = ctk.CTkSwitch(head, text="Pro", variable=self.pro_mode, command=self._toggle_pro)
        self.pro_switch.grid(row=0, column=9, padx=(0, 12))

        self.status = ctk.StringVar(value={
            "up_to_date": "Ready — dependencies verified",
            "updated": "Ready — engine updated",
            "installed": "Ready — dependencies installed",
            "offline": "Ready — offline mode",
        }.get(report.status, "Ready"))
        if not report.ffmpeg_ready:
            self.status.set("Ready — ffmpeg unavailable; progressive downloads remain available")
        ctk.CTkLabel(self, textvariable=self.status, anchor="w").grid(row=1, column=0, sticky="ew", padx=18, pady=(7, 4))

        self.clipboard_banner = ctk.CTkFrame(self, fg_color="#202b3b")
        self.clipboard_label = ctk.CTkLabel(self.clipboard_banner, text="Link detected in clipboard", anchor="w")
        self.clipboard_label.pack(side="left", padx=10, pady=5)
        self.clipboard_fetch_button = ctk.CTkButton(self.clipboard_banner, text="Fetch", width=70, command=self._fetch_clipboard)
        self.clipboard_fetch_button.pack(side="left", padx=4)
        self.clipboard_quick_button = ctk.CTkButton(self.clipboard_banner, text="Quick Download", width=115, command=self._quick_download_clipboard)
        self.clipboard_quick_button.pack(side="left", padx=4)
        self.clipboard_dismiss_button = ctk.CTkButton(self.clipboard_banner, text="Dismiss", width=70, command=self.clipboard_banner.grid_remove)
        self.clipboard_dismiss_button.pack(side="left", padx=4)

        body = ctk.CTkFrame(self, fg_color="transparent")
        body.grid(row=3, column=0, sticky="nsew", padx=14, pady=6)
        body.grid_columnconfigure(0, weight=3)
        body.grid_columnconfigure(1, weight=1)
        body.grid_rowconfigure(0, weight=1)

        table = ctk.CTkFrame(body)
        table.grid(row=0, column=0, sticky="nsew", padx=(0, 8))
        table.grid_rowconfigure(0, weight=1)
        table.grid_columnconfigure(0, weight=1)
        self.tree = ttk.Treeview(table, columns=("select", "title", "channel", "views", "duration"), show="headings", selectmode="browse")
        for col, title, width in (("select", "✓", 48), ("title", "Title", 430), ("channel", "Channel", 190), ("views", "Views", 100), ("duration", "Duration", 90)):
            self.tree.heading(col, text=title, command=lambda c=col: self._sort(c))
            self.tree.column(col, width=width, anchor="w")
        self.tree.grid(row=0, column=0, sticky="nsew")
        scroll = ttk.Scrollbar(table, orient="vertical", command=self.tree.yview)
        scroll.grid(row=0, column=1, sticky="ns")
        self.tree.configure(yscrollcommand=scroll.set)
        self.tree.bind("<<TreeviewSelect>>", self._select)
        self.tree.bind("<Button-1>", self._toggle_row)

        self.menu = tk.Menu(self, tearoff=False)
        self.menu.add_command(label="Download Selected", command=self._download_selected_or_focused)
        self.menu.add_command(label="⬇ Download All", command=self._download_all)
        self.menu.add_separator()
        self.menu.add_command(label="Export", command=self._export)
        self.menu.add_command(label="Remove", command=self._remove_selected)
        self.tree.bind("<Button-3>", self._context_menu)

        side = ctk.CTkFrame(body, width=280)
        side.grid(row=0, column=1, sticky="nsew")
        side.grid_propagate(False)
        self.thumb = ctk.CTkLabel(side, text="Select a video", height=170)
        self.thumb.pack(fill="x", padx=12, pady=12)
        self.save_thumb_button = ctk.CTkButton(side, text="Save HD Thumbnail", command=self._save_thumbnail)
        self.save_thumb_button.pack(fill="x", padx=12, pady=(0, 8))
        self.transcript_txt_button = ctk.CTkButton(side, text="Transcript (.txt)", command=lambda: self._save_transcript("txt"))
        self.transcript_txt_button.pack(fill="x", padx=12, pady=(0, 6))
        self.subtitles_srt_button = ctk.CTkButton(side, text="Subtitles (.srt)", command=lambda: self._save_transcript("srt"))
        self.subtitles_srt_button.pack(fill="x", padx=12, pady=(0, 8))
        self.ai_summary_button = ctk.CTkButton(side, text="✨ AI Summary", command=self._ai_summary)
        self.ai_summary_button.pack(fill="x", padx=12, pady=(0, 6))
        self.comments_button = ctk.CTkButton(side, text="Export Comments", command=self._export_comments)
        self.comments_button.pack(fill="x", padx=12, pady=(0, 8))
        self.inspector = ctk.CTkLabel(side, text="Video details appear here", wraplength=245, justify="left", anchor="nw")
        self.inspector.pack(fill="both", expand=True, padx=14, pady=8)

        dock = ctk.CTkFrame(self)
        dock.grid(row=4, column=0, sticky="ew", padx=14, pady=(4, 8))
        actions = ctk.CTkFrame(dock, fg_color="transparent")
        actions.pack(fill="x", padx=4, pady=(3, 0))
        options = ctk.CTkFrame(dock, fg_color="transparent")
        options.pack(fill="x", padx=4, pady=(0, 3))

        self.download_selected_button = ctk.CTkButton(actions, text="Download Selected", command=self._download_selected)
        self.download_selected_button.pack(side="left", padx=4, pady=4)
        self.download_all_button = ctk.CTkButton(actions, text="⬇ Download All", command=self._download_all)
        self.download_all_button.pack(side="left", padx=4, pady=4)
        self.export_button = ctk.CTkButton(actions, text="Export", command=self._export)
        self.export_button.pack(side="left", padx=4, pady=4)
        self.analytics_button = ctk.CTkButton(actions, text="Analytics", command=self._analytics)
        self.analytics_button.pack(side="left", padx=4, pady=4)
        self.queue_button = ctk.CTkButton(actions, text="Queue / History", command=self._open_queue)
        self.queue_button.pack(side="left", padx=4, pady=4)
        self.import_urls_button = ctk.CTkButton(actions, text="Import URLs", command=self._import_urls)
        self.import_urls_button.pack(side="left", padx=4, pady=4)
        self.batch_txt_button = ctk.CTkButton(actions, text="Batch .txt", command=lambda: self._batch_transcripts("txt"))
        self.batch_txt_button.pack(side="left", padx=4, pady=4)
        self.batch_srt_button = ctk.CTkButton(actions, text="Batch .srt", command=lambda: self._batch_transcripts("srt"))
        self.batch_srt_button.pack(side="left", padx=4, pady=4)

        self.select_all_button = ctk.CTkButton(options, text="Select All Filtered", command=self._select_all_filtered)
        self.select_all_button.pack(side="left", padx=4, pady=4)
        self.clear_sel_button = ctk.CTkButton(options, text="Clear Selection", command=self._clear_selection)
        self.clear_sel_button.pack(side="left", padx=4, pady=4)
        self.selection_summary = ctk.StringVar(value="0 selected")
        ctk.CTkLabel(options, textvariable=self.selection_summary).pack(side="left", padx=7)
        self.preset = ctk.CTkOptionMenu(options, values=PRESET_VALUES)
        default_preset = LEGACY_PRESET_MAP.get(self.settings.default_preset, self.settings.default_preset)
        self.preset.set(default_preset if default_preset in PRESET_VALUES else PRESET_VALUES[0])
        self.preset.pack(side="left", padx=4)
        self.content_tab = ctk.CTkOptionMenu(options, values=["Videos", "Shorts", "Live", "All"])
        self.content_tab.set("All")
        self.content_tab.pack(side="left", padx=4)
        self.filter = ctk.CTkEntry(options, placeholder_text="Filter titles", width=170)
        self.filter.pack(side="right", padx=7)
        self.filter.bind("<KeyRelease>", lambda _e: self._render())

        # Dedicated row in dock so Pro controls never overflow the options bar
        self.pro_controls = ctk.CTkFrame(dock, fg_color="transparent")
        self.limit_entry = ctk.CTkEntry(self.pro_controls, placeholder_text="Limit", width=90)
        self.limit_entry.pack(side="left", padx=6, pady=(0, 4))
        self.deep_scan = ctk.BooleanVar(value=False)
        ctk.CTkCheckBox(self.pro_controls, text="Deep scan", variable=self.deep_scan).pack(side="left", padx=6, pady=(0, 4))
        self.clip_start_entry = ctk.CTkEntry(self.pro_controls, placeholder_text="Clip start (e.g. 0:15)", width=130)
        self.clip_start_entry.pack(side="left", padx=4, pady=(0, 4))
        self.clip_end_entry = ctk.CTkEntry(self.pro_controls, placeholder_text="Clip end (e.g. 0:45)", width=130)
        self.clip_end_entry.pack(side="left", padx=4, pady=(0, 4))
        if self.settings.pro_mode:
            self.pro_controls.pack(fill="x", padx=4, pady=(0, 3))

        self.bind("<Control-z>", self._undo_remove)
        self._apply_translations()

    @staticmethod
    def _version():
        return get_engine_version()

    def t(self, key):
        return self.translator.t(key)

    def _apply_theme(self):
        dark = self.settings.theme == "dark" or (self.settings.theme == "system" and ctk.get_appearance_mode().lower() == "dark")
        bg = "#171a23" if dark else "#ffffff"
        fg = "#f0f6fc" if dark else "#1f2328"
        field = "#0f1117" if dark else "#f6f8fa"
        accent = "#e53935" if dark else "#d32f2f"
        style = ttk.Style(self)
        try:
            style.theme_use("clam")
        except tk.TclError:
            pass
        style.configure("Treeview", background=bg, foreground=fg, fieldbackground=bg, rowheight=27, bordercolor=field)
        style.map("Treeview", background=[("selected", accent)], foreground=[("selected", "white")])
        style.configure("Treeview.Heading", background=field, foreground=fg, relief="flat")
        style.map("Treeview.Heading", background=[("active", accent)], foreground=[("active", "white")])

    def _apply_translations(self):
        self.brand_label.configure(text=self.t("app_name"))
        self.url.configure(placeholder_text=self.t("url"))
        self.fetch_button.configure(text=self.t("fetch"))
        self.stop_button.configure(text=self.t("stop"))
        self.repair_button.configure(text=self.t("verify_repair"))
        self.save_bookmark_button.configure(text=self.t("save_bookmark"))
        self.bookmarks_button.configure(text=self.t("bookmarks"))
        self.settings_button.configure(text=self.t("settings"))
        self.pro_switch.configure(text=self.t("pro"))
        self.filter.configure(placeholder_text=self.t("filter"))
        self.download_selected_button.configure(text=self.t("download_selected"))
        self.download_all_button.configure(text=self.t("download_all"))
        self.export_button.configure(text=self.t("export"))
        self.analytics_button.configure(text=self.t("analytics"))
        self.queue_button.configure(text=self.t("queue_history"))
        self.import_urls_button.configure(text=self.t("import_urls"))
        self.batch_txt_button.configure(text=self.t("batch_txt"))
        self.batch_srt_button.configure(text=self.t("batch_srt"))
        self.select_all_button.configure(text=self.t("select_all_filtered"))
        self.clear_sel_button.configure(text=self.t("clear_selection"))
        self.save_thumb_button.configure(text=self.t("save_thumbnail"))
        self.transcript_txt_button.configure(text=self.t("transcript_txt"))
        self.subtitles_srt_button.configure(text=self.t("subtitles_srt"))
        self.comments_button.configure(text=self.t("comments"))
        self.ai_summary_button.configure(text=self.t("ai_summary"))
        self.clipboard_label.configure(text=self.t("clipboard_detected"))
        self.clipboard_fetch_button.configure(text=self.t("fetch"))
        self.clipboard_quick_button.configure(text=self.t("quick_download"))
        self.clipboard_dismiss_button.configure(text=self.t("dismiss"))
        self.tree.heading("title", text=self.t("col_title"))
        self.tree.heading("channel", text=self.t("col_channel"))
        self.tree.heading("views", text=self.t("col_views"))
        self.tree.heading("duration", text=self.t("col_duration"))
        if self.preview is None:
            self.thumb.configure(text=self.t("select_video"))
            self.inspector.configure(text=self.t("video_details"))
        if hasattr(self, "content_tab"):
            values = [self.t("videos"), self.t("shorts"), self.t("live"), self.t("all")]
            self.content_tab.configure(values=values)
            self.content_tab.set(self.t("all"))

    def _worker(self, fn, kind):
        self.status.set("Working…")
        if kind in {"fetch", "batch_fetch"}:
            self.stop_button.configure(state="normal")

        def run():
            try:
                self.events.put((kind, fn(), None))
            except Exception as e:
                self.events.put((kind, None, e))

        threading.Thread(target=run, daemon=True).start()

    def _stop_fetch(self):
        if self.fetch_stop:
            self.fetch_stop.set()
            self.status.set("Stopping fetch…")
            self.stop_button.configure(state="disabled")

    def _fetch(self):
        value = self.url.get().strip()
        if not value:
            return
        try:
            limit = parse_limit(self.limit_entry.get()) if self.settings.pro_mode else None
        except ValueError as exc:
            messagebox.showerror("Invalid limit", str(exc))
            return
        deep = bool(self.deep_scan.get()) if self.settings.pro_mode else False
        tab = {self.t("videos"): "Videos", self.t("shorts"): "Shorts", self.t("live"): "Live", self.t("all"): "All"}.get(self.content_tab.get(), "All")
        self.fetch_stop = threading.Event()
        self._worker(
            lambda: fetch(value, limit=limit, deep=deep, stop_event=self.fetch_stop, content_tab=tab, settings=self.settings, events=self.events),
            "fetch",
        )

    def _check_clipboard(self):
        try:
            if self.settings.clipboard_watcher and self.focus_get() is not None:
                value = self.clipboard_get().strip()
                if value and value != self.clipboard_last and ("http://" in value.lower() or "https://" in value.lower() or value.lower().startswith("www.")):
                    try:
                        normalize_input(value)
                    except ValueError:
                        pass
                    else:
                        self.clipboard_last = value
                        self.detected_clipboard = value
                        self.clipboard_banner.grid(row=2, column=0, sticky="ew", padx=14, pady=(0, 4))
        except tk.TclError:
            pass
        self.after(1200, self._check_clipboard)

    def _fetch_clipboard(self):
        if getattr(self, "detected_clipboard", None):
            self.url.delete(0, "end")
            self.url.insert(0, self.detected_clipboard)
            self.clipboard_banner.grid_remove()
            self._fetch()

    def _quick_download_clipboard(self):
        self.quick_download_pending = True
        self._fetch_clipboard()

    def _repair(self):
        from core.bootstrap import bootstrap
        self._worker(lambda: bootstrap(), "repair")

    def _context_menu(self, event):
        row = self.tree.identify_row(event.y)
        if row:
            self.tree.selection_set(row)
        self.menu.tk_popup(event.x_root, event.y_root)

    def _remove_selected(self):
        checked = [item for item in self.items if item.selected]
        if checked:
            removed = checked
        else:
            selected = self.tree.selection()
            if not selected:
                return
            removed = [self.visible[int(row)] for row in selected if int(row) < len(self.visible)]
        if not removed:
            return
        self.removed_stack.append(removed)
        removed_ids = {id(item) for item in removed}
        self.items = [item for item in self.items if id(item) not in removed_ids]
        if self.preview and id(self.preview) in removed_ids:
            self.preview = None
            self.preview_token += 1
            self.thumb.configure(image=None, text=self.t("select_video"))
            self.thumb.image = None
            self.inspector.configure(text=self.t("video_details"))
        self._render()

    def _undo_remove(self, _event=None):
        if self.removed_stack:
            self.items.extend(self.removed_stack.pop())
            self._render()
            self.status.set("Removed video(s) restored")
        return "break"

    def _poll(self):
        queue_dirty = False
        try:
            while True:
                event = self.events.get_nowait()
                if isinstance(event, dict):
                    kind = event.get("type")
                    value = event
                    error = None
                else:
                    kind, value, error = event
                if kind in {"fetch", "batch_fetch"}:
                    self.stop_button.configure(state="disabled")
                if error:
                    if isinstance(error, FetchCancelled):
                        self.quick_download_pending = False
                        self.status.set("Fetch cancelled")
                    else:
                        card = classify_error(str(error))
                        self.status.set(card["message"])
                        messagebox.showerror(card["title"], card["message"] + "\n\n" + card["technical"][:900])
                elif kind == "log":
                    msg = value.get("message", "")
                    if msg:
                        self.status.set(msg[:120])
                elif kind == "fetch":
                    self.channel, self.items, _errors = value
                    self._render()
                    self.status.set(f"Loaded {len(self.items)} video(s)")
                    if _errors:
                        self.status.set(f"Loaded {len(self.items)}; {len(_errors)} fetch warning(s)")
                    if self.quick_download_pending:
                        self.quick_download_pending = False
                        if self.items:
                            self._download([self.items[0]])
                elif kind == "batch_fetch":
                    sources, videos, warnings = value
                    offset = len(self.items)
                    for item in videos:
                        item.index = offset + 1
                        offset += 1
                    self.items.extend(videos)
                    self.channel = sources[-1] if sources else self.channel
                    self._render()
                    self.status.set(f"Imported {len(videos)} videos from {len(sources)} URL(s)" + (f"; {len(warnings)} warning(s)" if warnings else ""))
                elif kind == "batch_transcripts":
                    saved, failed = value
                    self.status.set(f"Saved {len(saved)} transcript(s); {len(failed)} failed")
                    if failed:
                        messagebox.showinfo("Batch transcripts", f"Saved {len(saved)} transcript(s). {len(failed)} unavailable or failed.")
                elif kind == "comments":
                    self.status.set(f"Exported {value[0]} comments to {value[1]}")
                elif kind == "ai_summary":
                    self._show_ai_summary(value)
                elif kind == "queue_update":
                    job_data = {k: v for k, v in value.items() if k != "type"}
                    self._jobs_cache[job_data["job_id"]] = job_data
                    queue_dirty = True
                    if job_data.get("status") == "completed" and self.settings.notify_on_complete:
                        try:
                            import winsound
                            winsound.MessageBeep(winsound.MB_OK)
                        except Exception:
                            pass
                    self.status.set(f"Queue: {job_data.get('status')} — {job_data.get('title', '')}")
                    if job_data.get("status") == "failed" and job_data.get("error_message"):
                        card = classify_error(job_data["error_message"])
                        self.status.set(f"{card['title']}: {card['message']}")
                elif kind == "queue_cleared":
                    self._jobs_cache = {jid: j for jid, j in self._jobs_cache.items() if j.get("status") in ACTIVE_STATUSES}
                    queue_dirty = True
                    self.status.set("Download history cleared")
                elif kind == "export":
                    self.status.set(f"Exported {len(self.visible)} videos")
                elif kind == "repair":
                    self.status.set("Ready — dependencies verified" if value.ffmpeg_ready else "Ready — ffmpeg unavailable; progressive downloads remain available")
                    messagebox.showinfo("Dependency check", self.status.get())
                elif kind == "thumbnail":
                    item, token, image = value
                    photo = ImageTk.PhotoImage(image)
                    self._set_thumb(item, token, photo)
                elif kind == "thumbnail_saved":
                    self.status.set(f"Thumbnail saved: {value}")
                elif kind == "transcript":
                    self.status.set(f"Transcript saved: {value}")
        except queue.Empty:
            pass
        if queue_dirty:
            self._refresh_queue()
        self.after(100, self._poll)

    def _update_selection_summary(self):
        selected = [item for item in self.items if item.selected]
        known = [item.filesize_approx for item in selected if item.filesize_approx]
        estimate = f"~{sum(known) / 1_000_000_000:.2f} GB" if known else "size est. unavailable"
        self.selection_summary.set(f"{len(selected)} selected · {estimate}")

    def _render(self):
        key = self.filter.get().strip().casefold() if hasattr(self, "filter") else ""
        self.visible = [i for i in self.items if key in i.title.casefold()]
        self.tree.delete(*self.tree.get_children())
        for i, item in enumerate(self.visible):
            views_str = f"{item.views:,}" if item.views is not None else "—"
            self.tree.insert("", "end", iid=str(i), values=("☑" if item.selected else "☐", item.title, item.channel, views_str, self._duration(item.duration)))
        self._update_selection_summary()

    def _toggle_pro(self):
        self.settings.pro_mode = bool(self.pro_mode.get())
        self.store.save_settings(self.settings)
        if self.settings.pro_mode:
            self.pro_controls.pack(fill="x", padx=4, pady=(0, 3))
        else:
            self.pro_controls.pack_forget()

    def _select_all_filtered(self):
        for i, item in enumerate(self.visible):
            item.selected = True
            if self.tree.exists(str(i)):
                self.tree.set(str(i), "select", "☑")
        self._update_selection_summary()

    def _clear_selection(self):
        for item in self.items:
            item.selected = False
        for i in range(len(self.visible)):
            if self.tree.exists(str(i)):
                self.tree.set(str(i), "select", "☐")
        self._update_selection_summary()

    @staticmethod
    def _duration(sec):
        if sec is None:
            return "—"
        total = max(0, int(sec))
        h, rem = divmod(total, 3600)
        m, s = divmod(rem, 60)
        return f"{h}:{m:02}:{s:02}" if h else f"{m}:{s:02}"

    def _toggle_row(self, event):
        if self.tree.identify_column(event.x) == "#1":
            row = self.tree.identify_row(event.y)
            if row:
                item = self.visible[int(row)]
                item.selected = not item.selected
                self.tree.set(row, "select", "☑" if item.selected else "☐")
                self._update_selection_summary()
                return "break"

    def _select(self, _event):
        rows = self.tree.selection()
        if not rows:
            return
        idx = int(rows[0])
        if idx >= len(self.visible):
            return
        item = self.visible[idx]
        self.preview = item
        self.preview_token += 1
        token = self.preview_token
        views_str = f"{item.views:,}" if item.views is not None else "—"
        self.inspector.configure(text=f"{item.title}\n\nChannel: {item.channel}\nViews: {views_str}\nDuration: {self._duration(item.duration)}\nURL: {item.url}")
        if item.thumbnail_url or item.video_id:
            threading.Thread(target=self._load_thumb, args=(item, token), daemon=True).start()

    @staticmethod
    def _thumbnail_candidates(item, prefer_hd=False) -> list[str]:
        urls = []
        if prefer_hd and item.video_id and ("youtube.com" in item.url or "youtu.be" in item.url):
            urls.extend([
                f"https://i.ytimg.com/vi/{item.video_id}/maxresdefault.jpg",
                f"https://i.ytimg.com/vi/{item.video_id}/sddefault.jpg",
                f"https://i.ytimg.com/vi/{item.video_id}/hqdefault.jpg",
            ])
        if item.thumbnail_url and item.thumbnail_url not in urls:
            urls.append(item.thumbnail_url)
        return urls

    @staticmethod
    def _fetch_image_bytes(urls: list[str], timeout: int = 12) -> bytes:
        last_err = None
        for url in urls:
            try:
                req = urllib.request.Request(url, headers={"User-Agent": "YouTube-Swiss-Knife"})
                with urllib.request.urlopen(req, timeout=timeout) as resp:
                    data = resp.read()
                if data:
                    return data
            except Exception as exc:
                last_err = exc
        raise RuntimeError(f"Could not download thumbnail: {last_err}")

    def _load_thumb(self, item, token):
        try:
            data = self._fetch_image_bytes(self._thumbnail_candidates(item, prefer_hd=False), timeout=12)
            image = Image.open(io.BytesIO(data))
            image.thumbnail((250, 160))
            self.events.put(("thumbnail", (item, token, image.copy()), None))
        except Exception:
            pass

    def _set_thumb(self, item, token, photo):
        if token == self.preview_token and self.preview is item:
            self.thumb.configure(image=photo, text="")
            self.thumb.image = photo

    def _save_thumbnail(self):
        item = self.preview
        if not item or (not item.thumbnail_url and not item.video_id):
            return
        path = filedialog.asksaveasfilename(
            defaultextension=".jpg",
            initialfile=f"{item.video_id or 'thumbnail'}.jpg",
            filetypes=[("JPEG image", "*.jpg"), ("PNG image", "*.png"), ("WEBP image", "*.webp"), ("All files", "*.*")],
        )
        if not path:
            return

        def work():
            data = self._fetch_image_bytes(self._thumbnail_candidates(item, prefer_hd=True), timeout=15)
            image = Image.open(io.BytesIO(data))
            ext = Path(path).suffix.lower()
            if ext in {".jpg", ".jpeg"}:
                image.convert("RGB").save(path, format="JPEG", quality=95)
            elif ext == ".png":
                image.save(path, format="PNG")
            elif ext == ".webp":
                image.save(path, format="WEBP", quality=95)
            else:
                image.convert("RGB").save(path, format="JPEG", quality=95)
            return path

        self._worker(work, "thumbnail_saved")

    def _save_transcript(self, fmt):
        item = self.preview
        if not item:
            return
        path = filedialog.asksaveasfilename(defaultextension=f".{fmt}", initialfile=f"{item.video_id or 'transcript'}.{fmt}", filetypes=[(fmt.upper(), f"*.{fmt}")])
        if path:
            self._worker(lambda: extract_transcript(item.url, path, fmt=fmt, languages=self.settings.preferred_sub_langs, settings=self.settings), "transcript")

    def _import_urls(self):
        path = filedialog.askopenfilename(filetypes=[("Text URL list", "*.txt"), ("All files", "*.*")])
        if not path:
            return
        try:
            urls = [line.strip() for line in Path(path).read_text(encoding="utf-8-sig").splitlines() if line.strip() and not line.lstrip().startswith("#")]
            if len(urls) > 100:
                messagebox.showerror("URL list too large", "Import up to 100 URLs at a time.")
                return
            if not urls:
                messagebox.showinfo("Import URLs", "No URLs found in that file.")
                return
        except OSError as exc:
            messagebox.showerror("Import URLs", str(exc))
            return
        self.fetch_stop = threading.Event()
        self._worker(lambda: fetch_many(urls, limit=25, stop_event=self.fetch_stop, settings=self.settings, events=self.events), "batch_fetch")

    def _batch_transcripts(self, fmt):
        selected = [x for x in self.items if x.selected]
        if not selected:
            messagebox.showinfo("Batch transcripts", "Select videos in the list first.")
            return
        folder = filedialog.askdirectory(initialdir=self.settings.default_download_dir)
        if folder:
            self._worker(lambda: export_transcripts(selected, folder, fmt, self.settings.preferred_sub_langs, settings=self.settings), "batch_transcripts")

    def _export_comments(self):
        item = self.preview
        if not item:
            messagebox.showinfo("Export comments", "Select a video first.")
            return
        path = filedialog.asksaveasfilename(defaultextension=".csv", initialfile=f"{item.video_id or 'comments'}_comments.csv", filetypes=[("CSV", "*.csv"), ("JSON", "*.json")])
        if not path:
            return
        fmt = Path(path).suffix.lower().lstrip(".")

        def work():
            comments = fetch_comments(item.url, max_comments=1000, settings=self.settings)
            export_comments(comments, path, fmt)
            return len(comments), path

        self._worker(work, "comments")

    def _ai_summary(self):
        item = self.preview
        if not item:
            messagebox.showinfo("AI Summary", "Select a video first.")
            return
        if self.settings.ai_provider not in {"gemini", "ollama"}:
            messagebox.showinfo("AI Summary", "Choose Gemini or Ollama in Settings first.")
            return

        def work():
            with tempfile.TemporaryDirectory(prefix="ytswk-ai-") as temp:
                path = Path(temp) / "transcript.txt"
                extract_transcript(item.url, str(path), "txt", self.settings.preferred_sub_langs, settings=self.settings)
                transcript = path.read_text(encoding="utf-8", errors="replace")
            return summarize_transcript(
                transcript,
                self.settings.ai_provider,
                api_key=self.settings.gemini_api_key,
                model=self.settings.gemini_model,
                ollama_url=self.settings.ollama_url,
                ollama_model=self.settings.ollama_model,
            )

        self._worker(work, "ai_summary")

    def _show_ai_summary(self, text):
        win = ctk.CTkToplevel(self)
        win.title("AI Summary")
        win.geometry("700x560")
        win.transient(self)
        box = ctk.CTkTextbox(win, wrap="word")
        box.pack(fill="both", expand=True, padx=14, pady=14)
        box.insert("1.0", text)
        box.configure(state="disabled")

    def _save_bookmark(self):
        url = self.url.get().strip()
        if not url:
            messagebox.showinfo("Bookmarks", "Fetch or enter a channel URL first.")
            return
        name = (self.channel.name if self.channel else "") or url
        entries = self.bookmarks if isinstance(self.bookmarks, list) else []
        entries = [x for x in entries if not (isinstance(x, dict) and x.get("url") == url)]
        entries.append({"name": name, "url": url})
        self.bookmarks = entries
        self.store.save_bookmarks(entries)
        self.status.set("Channel saved to bookmarks")

    def _open_bookmarks(self):
        win = ctk.CTkToplevel(self)
        win.title("Saved Channels")
        win.geometry("520x420")
        win.transient(self)
        entries = self.bookmarks if isinstance(self.bookmarks, list) else []
        if not entries:
            ctk.CTkLabel(win, text="No saved channels yet").pack(padx=20, pady=24)
            return
        for idx, row in enumerate(entries):
            if isinstance(row, str):
                name = url = row
            else:
                name = row.get("name") or row.get("title") or row.get("url", "")
                url = row.get("url", "")
            line = ctk.CTkFrame(win)
            line.pack(fill="x", padx=10, pady=5)
            ctk.CTkLabel(line, text=name, anchor="w", wraplength=270).pack(side="left", fill="x", expand=True, padx=8)
            ctk.CTkButton(line, text="Load", width=70, command=lambda u=url: (self.url.delete(0, "end"), self.url.insert(0, u), win.destroy())).pack(side="left", padx=4)
            ctk.CTkButton(line, text="Remove", width=75, command=lambda i=idx: self._delete_bookmark(i, win)).pack(side="left", padx=4)

    def _delete_bookmark(self, index, window):
        if isinstance(self.bookmarks, list) and 0 <= index < len(self.bookmarks):
            self.bookmarks.pop(index)
            self.store.save_bookmarks(self.bookmarks)
            window.destroy()
            self._open_bookmarks()

    def _open_settings(self):
        win = ctk.CTkToplevel(self)
        win.title("Settings")
        win.geometry("620x780")
        win.transient(self)
        pane = ctk.CTkScrollableFrame(win)
        pane.pack(fill="both", expand=True, padx=10, pady=10)
        ctk.CTkLabel(pane, text="Default download folder").pack(anchor="w", padx=10, pady=(8, 4))
        row = ctk.CTkFrame(pane, fg_color="transparent")
        row.pack(fill="x", padx=6)
        folder = ctk.CTkEntry(row)
        folder.pack(side="left", fill="x", expand=True, padx=(0, 6))
        folder.insert(0, self.settings.default_download_dir)

        def browse():
            value = filedialog.askdirectory(initialdir=folder.get() or None)
            if value:
                folder.delete(0, "end")
                folder.insert(0, value)

        ctk.CTkButton(row, text="Browse", width=80, command=browse).pack(side="right")
        theme = self._option(pane, "Appearance", ["dark", "light", "system"], self.settings.theme)
        language = self._option(pane, "Language", ["en", "fr", "ar"], self.settings.language)
        current_preset = LEGACY_PRESET_MAP.get(self.settings.default_preset, self.settings.default_preset)
        default_preset = self._option(pane, "Default download preset", PRESET_VALUES, current_preset)
        default_export = self._option(pane, "Default export format", ["csv", "json", "txt", "md"], self.settings.default_export_format)
        include_titles_var = ctk.BooleanVar(value=self.settings.include_titles_on_export)
        ctk.CTkCheckBox(pane, text="Include titles in .txt exports", variable=include_titles_var).pack(anchor="w", padx=10, pady=(4, 4))
        ai_provider = self._option(pane, "AI summary provider", ["none", "gemini", "ollama"], self.settings.ai_provider)
        gemini_key = self._entry(pane, "Gemini API key (optional)", self.settings.gemini_api_key)
        gemini_key.configure(show="●")
        gemini_model = self._entry(pane, "Gemini model", self.settings.gemini_model)
        ollama_url = self._entry(pane, "Ollama server URL", self.settings.ollama_url)
        ollama_model = self._entry(pane, "Ollama model", self.settings.ollama_model)
        workers = self._option(pane, "Concurrent downloads (1–3)", ["1", "2", "3"], str(self.settings.max_concurrent_downloads))
        cookie_source = self._option(pane, "Browser cookies", ["none", "chrome", "firefox", "edge", "brave", "file"], self.settings.cookie_source)
        cookie_row = ctk.CTkFrame(pane, fg_color="transparent")
        cookie_row.pack(fill="x", padx=6, pady=4)
        cookie_path = ctk.CTkEntry(cookie_row, placeholder_text="cookies.txt path")
        cookie_path.pack(side="left", fill="x", expand=True, padx=(0, 6))
        cookie_path.insert(0, self.settings.cookie_file_path)

        def browse_cookie():
            value = filedialog.askopenfilename(filetypes=[("Cookie files", "*.txt"), ("All files", "*.*")])
            if value:
                cookie_path.delete(0, "end")
                cookie_path.insert(0, value)

        ctk.CTkButton(cookie_row, text="Choose cookies.txt", width=140, command=browse_cookie).pack(side="right")
        proxy = self._entry(pane, "HTTP/SOCKS proxy URL", self.settings.proxy_url)
        retries = self._entry(pane, "Retry count", str(self.settings.retries))
        fragments = self._entry(pane, "Concurrent fragments", str(self.settings.concurrent_fragments))
        archive_var = ctk.BooleanVar(value=self.settings.use_download_archive)
        ctk.CTkCheckBox(pane, text="Skip videos in download archive", variable=archive_var).pack(anchor="w", padx=10, pady=(8, 2))
        sponsor = self._option(pane, "SponsorBlock", ["off", "mark", "remove"], self.settings.sponsorblock_mode)
        categories = self._entry(pane, "SponsorBlock categories (comma separated)", ", ".join(self.settings.sponsorblock_categories or ["sponsor"]))
        chapters = ctk.BooleanVar(value=self.settings.embed_chapters)
        ctk.CTkCheckBox(pane, text="Embed chapters", variable=chapters).pack(anchor="w", padx=10, pady=2)
        split = ctk.BooleanVar(value=self.settings.split_chapters)
        ctk.CTkCheckBox(pane, text="Split into chapter files", variable=split).pack(anchor="w", padx=10, pady=2)
        metadata = ctk.BooleanVar(value=self.settings.embed_metadata)
        ctk.CTkCheckBox(pane, text="Embed metadata", variable=metadata).pack(anchor="w", padx=10, pady=2)
        thumbnail = ctk.BooleanVar(value=self.settings.embed_thumbnail)
        ctk.CTkCheckBox(pane, text="Embed thumbnail", variable=thumbnail).pack(anchor="w", padx=10, pady=2)
        subtitles = ctk.BooleanVar(value=self.settings.embed_subtitles)
        ctk.CTkCheckBox(pane, text="Download and embed subtitles", variable=subtitles).pack(anchor="w", padx=10, pady=2)
        audio = self._option(pane, "Preferred audio language", ["default", "en", "fr", "ar", "es", "de", "ja"], self.settings.preferred_audio_lang)
        subtitle_langs = self._entry(pane, "Subtitle languages (comma separated)", ", ".join(self.settings.preferred_sub_langs))
        template = self._entry(pane, "Filename template", self.settings.filename_template)
        preview = ctk.CTkLabel(pane, text="Example: Video Title [abc123].mp4", anchor="w")
        preview.pack(fill="x", padx=10, pady=(0, 5))
        template.bind("<KeyRelease>", lambda _e: preview.configure(text="Preview: " + (template.get().replace("%(title)s", "Video Title").replace("%(id)s", "abc123").replace("%(ext)s", "mp4"))))
        clipboard_var = ctk.BooleanVar(value=self.settings.clipboard_watcher)
        ctk.CTkCheckBox(pane, text="Detect links copied to clipboard", variable=clipboard_var).pack(anchor="w", padx=10, pady=(8, 0))
        notify_var = ctk.BooleanVar(value=self.settings.notify_on_complete)
        ctk.CTkCheckBox(pane, text="Chime when downloads finish", variable=notify_var).pack(anchor="w", padx=10, pady=(6, 0))
        archive_actions = ctk.CTkFrame(pane, fg_color="transparent")
        archive_actions.pack(fill="x", padx=6, pady=8)

        def open_archive():
            path = self.store.data / "archive.txt"
            if not path.exists():
                path.touch()
            os.startfile(str(path))

        def reset_archive():
            if messagebox.askyesno("Reset download archive", "Clear the duplicate-skip archive? Existing files will not be removed."):
                (self.store.data / "archive.txt").write_text("", encoding="utf-8")
                self.status.set("Download archive cleared")

        ctk.CTkButton(archive_actions, text="Open Archive", command=open_archive).pack(side="left", padx=4)
        ctk.CTkButton(archive_actions, text="Reset Archive", command=reset_archive).pack(side="left", padx=4)

        def save():
            try:
                retry_count = max(0, int(retries.get()))
                fragment_count = max(1, min(16, int(fragments.get())))
            except ValueError:
                messagebox.showerror("Invalid setting", "Retry and fragment counts must be whole numbers.")
                return
            self.settings.default_download_dir = folder.get().strip() or self.settings.default_download_dir
            self.settings.theme = theme.get()
            self.settings.default_preset = default_preset.get()
            self.settings.default_export_format = default_export.get()
            self.settings.include_titles_on_export = bool(include_titles_var.get())
            self.settings.max_concurrent_downloads = int(workers.get())
            self.settings.language = language.get()
            self.settings.ai_provider = ai_provider.get()
            self.settings.gemini_api_key = gemini_key.get().strip()
            self.settings.gemini_model = gemini_model.get().strip() or "gemini-3.8-flash"
            self.settings.ollama_url = ollama_url.get().strip() or "http://localhost:11434"
            self.settings.ollama_model = ollama_model.get().strip() or "llama3.2"
            self.settings.clipboard_watcher = bool(clipboard_var.get())
            self.settings.notify_on_complete = bool(notify_var.get())
            self.settings.cookie_source = cookie_source.get()
            self.settings.cookie_file_path = cookie_path.get().strip()
            self.settings.proxy_url = proxy.get().strip()
            self.settings.retries = retry_count
            self.settings.concurrent_fragments = fragment_count
            self.settings.use_download_archive = bool(archive_var.get())
            self.settings.sponsorblock_mode = sponsor.get()
            self.settings.sponsorblock_categories = [v.strip() for v in categories.get().split(",") if v.strip()]
            self.settings.embed_chapters = bool(chapters.get())
            self.settings.split_chapters = bool(split.get())
            self.settings.embed_metadata = bool(metadata.get())
            self.settings.embed_thumbnail = bool(thumbnail.get())
            self.settings.embed_subtitles = bool(subtitles.get())
            self.settings.preferred_audio_lang = audio.get()
            self.settings.preferred_sub_langs = [v.strip() for v in subtitle_langs.get().split(",") if v.strip()]
            self.settings.filename_template = template.get().strip() or self.settings.filename_template
            self.preset.set(self.settings.default_preset)
            self.download_queue.resize(self.settings.max_concurrent_downloads)
            self.download_queue.set_settings(self.settings)
            ctk.set_appearance_mode({"dark": "Dark", "light": "Light", "system": "System"}[self.settings.theme])
            self.translator.language = self.settings.language
            self._apply_theme()
            self._apply_translations()
            self.store.save_settings(self.settings)
            self.status.set("Settings saved")
            win.destroy()

        ctk.CTkButton(pane, text="Save Settings", command=save).pack(anchor="e", padx=10, pady=14)

    @staticmethod
    def _entry(parent, label, value):
        ctk.CTkLabel(parent, text=label, anchor="w").pack(fill="x", padx=10, pady=(6, 2))
        entry = ctk.CTkEntry(parent)
        entry.pack(fill="x", padx=10, pady=(0, 4))
        entry.insert(0, value)
        return entry

    @staticmethod
    def _option(parent, label, values, current):
        ctk.CTkLabel(parent, text=label, anchor="w").pack(fill="x", padx=10, pady=(6, 2))
        menu = ctk.CTkOptionMenu(parent, values=values)
        menu.set(current if current in values else values[0])
        menu.pack(anchor="w", padx=10, pady=(0, 4))
        return menu

    def _sort(self, column):
        key = {
            "title": lambda x: x.title.casefold(),
            "channel": lambda x: x.channel.casefold(),
            "views": lambda x: x.views if x.views is not None else -1,
            "duration": lambda x: x.duration if x.duration is not None else -1,
        }.get(column)
        if key:
            self.items.sort(key=key, reverse=getattr(self, "_sort_desc", False))
            self._sort_desc = not getattr(self, "_sort_desc", False)
            self._render()

    def _download(self, items):
        if not items:
            messagebox.showinfo("Downloads", "Select one or more videos first.")
            return
        if len(items) > 10 and not messagebox.askyesno("Confirm download", f"Download {len(items)} videos?"):
            return
        dest = self.settings.default_download_dir
        known = sum((i.filesize_approx or 0) for i in items)
        probe = Path(dest)
        while not probe.exists() and probe.parent != probe:
            probe = probe.parent
        try:
            free = shutil.disk_usage(probe).free
        except OSError:
            free = None
        if free is not None and (free < 1_000_000_000 or (known and free < known * 1.1)):
            amount = f" Estimated size: {known / 1_000_000_000:.2f} GB." if known else " Some sizes are unavailable."
            if not messagebox.askyesno("Low disk space", f"Free space may be low.{amount} Continue?"):
                return
        preset = self.preset.get()
        quality = {"1080p MP4": "1080", "Best Available": "2160", "Compact 480p": "480", "Clip to GIF": "720"}.get(preset, "1080")
        clip_start = clip_end = None
        start_text = self.clip_start_entry.get().strip() if self.settings.pro_mode else ""
        end_text = self.clip_end_entry.get().strip() if self.settings.pro_mode else ""
        if start_text or end_text:
            clip_start = parse_timestamp(start_text)
            clip_end = parse_timestamp(end_text)
            if clip_start is None or clip_end is None or clip_end <= clip_start:
                messagebox.showerror("Invalid clip range", "Enter valid start and end times, and make sure the end is after the start.")
                return
        if preset == "Clip to GIF" and (clip_start is None or clip_end is None):
            messagebox.showinfo("Clip range required", "In Pro mode, enter clip start and end times before creating a GIF.")
            return
        ids = self.download_queue.enqueue(items, dest, quality=quality, clip_start=clip_start, clip_end=clip_end, format_ext="gif" if preset == "Clip to GIF" else "mp4")
        self.status.set(f"Queued {len(ids)} download(s)")
        self._open_queue()

    def _open_queue(self):
        if self.queue_window and self.queue_window.winfo_exists():
            self.queue_window.lift()
            self._refresh_queue()
            return
        win = ctk.CTkToplevel(self)
        win.title("Download Queue and History")
        win.geometry("940x540")
        win.transient(self)
        self.queue_window = win
        self.queue_tabs = ctk.CTkTabview(win)
        self.queue_tabs.pack(fill="both", expand=True, padx=12, pady=12)
        self.queue_tab = self.queue_tabs.add("Queue")
        self.history_tab = self.queue_tabs.add("History")
        cols = ("status", "title", "progress", "speed", "eta")
        self.queue_tree = ttk.Treeview(self.queue_tab, columns=cols, show="headings", selectmode="browse")
        self.history_tree = ttk.Treeview(self.history_tab, columns=("status", "title", "file", "completed"), show="headings", selectmode="browse")
        for tree, columns in ((self.queue_tree, cols), (self.history_tree, ("status", "title", "file", "completed"))):
            for col in columns:
                tree.heading(col, text=col.title())
                tree.column(col, width=220 if col in {"title", "file"} else 115, anchor="w")
            tree.pack(fill="both", expand=True, padx=6, pady=6)
        actions = ctk.CTkFrame(win)
        actions.pack(fill="x", padx=12, pady=(0, 12))
        for label, fn in (
            ("Pause", self._pause_job),
            ("Resume", self._resume_job),
            ("Cancel", self._cancel_job),
            ("Retry", self._retry_job),
            ("Open File", self._open_file),
            ("Show in Folder", self._show_folder),
            ("Clear History", self._clear_history),
        ):
            ctk.CTkButton(actions, text=label, width=105, command=fn).pack(side="left", padx=4, pady=7)
        win.bind("<Destroy>", lambda e: setattr(self, "queue_window", None) if e.widget is win else None)
        self._jobs_cache = {job["job_id"]: job for job in self.download_queue.list_jobs()}
        self._refresh_queue()

    @staticmethod
    def _sync_tree(tree: ttk.Treeview, rows: list[tuple[str, tuple]]):
        """Update rows in-place so active selection and scroll position stay intact."""
        selected = tree.selection()
        wanted_ids = [iid for iid, _ in rows]
        wanted_set = set(wanted_ids)
        for existing in list(tree.get_children()):
            if existing not in wanted_set:
                tree.delete(existing)
        for idx, (iid, values) in enumerate(rows):
            if tree.exists(iid):
                tree.item(iid, values=values)
            else:
                tree.insert("", idx, iid=iid, values=values)
        if selected and selected[0] in wanted_set:
            tree.selection_set(selected[0])

    def _refresh_queue(self):
        if not self.queue_window or not self.queue_window.winfo_exists():
            return
        jobs = sorted(self._jobs_cache.values(), key=lambda j: j.get("created_at") or "", reverse=True)
        active_rows = []
        history_rows = []
        for job in jobs:
            jid = job["job_id"]
            if job.get("status") in ACTIVE_STATUSES:
                active_rows.append((jid, (job["status"], job["title"], f"{job.get('progress', 0):.0f}%", job.get("speed", ""), job.get("eta", ""))))
            else:
                history_rows.append((jid, (job["status"], job["title"], job.get("filepath") or job.get("error_message") or "", job.get("completed_at") or "")))
        self._sync_tree(self.queue_tree, active_rows)
        self._sync_tree(self.history_tree, history_rows)

    def _selected_job_id(self):
        if not self.queue_window or not self.queue_window.winfo_exists():
            return None
        current_tab = self.queue_tabs.get() if self.queue_tabs else "Queue"
        primary = self.queue_tree if current_tab == "Queue" else self.history_tree
        secondary = self.history_tree if current_tab == "Queue" else self.queue_tree
        return next(iter(primary.selection() or secondary.selection()), None)

    def _pause_job(self):
        job = self._selected_job_id()
        if job:
            self.download_queue.pause(job)

    def _resume_job(self):
        job = self._selected_job_id()
        if job:
            self.download_queue.resume(job)

    def _cancel_job(self):
        job = self._selected_job_id()
        if job:
            self.download_queue.cancel(job)

    def _retry_job(self):
        job = self._selected_job_id()
        if job:
            self.download_queue.retry(job)

    def _clear_history(self):
        if messagebox.askyesno("Clear history", "Remove all completed, skipped, failed, and cancelled jobs from history?"):
            self.download_queue.clear_history()

    def _open_file(self):
        job = self._selected_job()
        if job and job.get("filepath") and Path(job["filepath"]).is_file():
            os.startfile(job["filepath"])

    def _show_folder(self):
        job = self._selected_job()
        if not job:
            return
        path = Path(job.get("filepath") or job["output_dir"])
        folder = path if path.is_dir() else path.parent
        if path.is_file() and os.name == "nt":
            subprocess.Popen(["explorer.exe", f"/select,{path}"], creationflags=subprocess.CREATE_NO_WINDOW)
        elif folder.exists():
            os.startfile(str(folder))

    def _selected_job(self):
        job_id = self._selected_job_id()
        if not job_id:
            return None
        return self._jobs_cache.get(job_id) or next((j for j in self.download_queue.list_jobs() if j["job_id"] == job_id), None)

    def _download_selected(self):
        self._download([x for x in self.items if x.selected])

    def _download_selected_or_focused(self):
        checked = [x for x in self.items if x.selected]
        if checked:
            self._download(checked)
        elif self.preview:
            self._download([self.preview])
        else:
            self._download([])

    def _download_all(self):
        self._download(self.visible)

    def _export(self):
        ext = (self.settings.default_export_format or "csv").lower().lstrip(".")
        if ext not in {"csv", "json", "txt", "md"}:
            ext = "csv"
        filetypes = [("CSV", "*.csv"), ("JSON", "*.json"), ("Text", "*.txt"), ("Markdown", "*.md")]
        filetypes.sort(key=lambda pair: 0 if pair[1] == f"*.{ext}" else 1)
        path = filedialog.asksaveasfilename(defaultextension=f".{ext}", filetypes=filetypes)
        if path:
            self._worker(
                lambda: export_items(self.visible, path, Path(path).suffix.lstrip("."), include_titles=self.settings.include_titles_on_export),
                "export",
            )

    def _analytics(self):
        result = summarize(self.items)
        text = (
            f"Videos: {result['count']}\n"
            f"Total views: {result['total_views']:,}\n"
            f"Average views: {result['average_views'] or 0:,.1f}\n"
            f"Median views: {result['median_views'] or 0:,.1f}\n"
            f"Total watch time: {self._duration(result['total_watch_seconds'])}\n\n"
            "Top title words\n" + "\n".join(f"{w} · {n}" for w, n in result["top_keywords"])
        )
        messagebox.showinfo("Channel Analytics", text)

    def close(self):
        try:
            if self.fetch_stop:
                self.fetch_stop.set()
            self.download_queue.close()
            self.store.save_settings(self.settings)
            self.store.save_bookmarks(self.bookmarks or [])
        finally:
            self.destroy()
