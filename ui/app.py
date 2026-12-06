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
import webbrowser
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
from ui.components import KeywordBarCanvas, KpiCard, SegmentedNav, StatusPill, ToastManager
from ui.dialogs import AiSummaryDialog, BookmarksDialog, LEGACY_PRESET_MAP, PRESET_VALUES, SettingsDialog
from ui.theme import (
    apply_treeview_style,
    configure_tree_tags,
    get_appearance_mode,
    normalize_theme_key,
    resolve_palette,
    resolve_ui_template,
)

ACTIVE_STATUSES = {"queued", "downloading", "processing", "paused"}


class MainWindow(ctk.CTk):
    def __init__(self, report, root_dir, locale_dir=None):
        super().__init__()
        self.title("YouTube Swiss Knife")
        self.geometry("1280x760")
        self.minsize(1020, 640)

        self.store = JsonStore(root_dir)
        self.bookmarks = self.store.migrate_bookmarks(Path(root_dir).parent)
        self.settings = self.store.load_settings()
        self.settings.theme = normalize_theme_key(self.settings.theme)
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
        self.removed_stack = []
        self.fetch_stop = None
        self._sort_col = None
        self._sort_desc = False
        self._duration_filter = "all"
        self._busy_tasks = 0
        self._progress_mode = "idle"
        self._last_summary_title = ""
        self._report = report
        self._filter_after = None
        self._analytics_dirty = True
        self._queue_dirty = True
        self._top_ranked_urls: dict[str, str] = {}

        self.download_queue = DownloadQueue(root_dir, self.events, self.settings.max_concurrent_downloads, settings=self.settings)
        self._jobs_cache = {job["job_id"]: job for job in self.download_queue.list_jobs()}

        self._appearance_mode = get_appearance_mode(self.settings.theme)
        ctk.set_appearance_mode(self._appearance_mode)
        self.palette = resolve_palette(self.settings.theme)
        self.ui_template = resolve_ui_template(getattr(self.settings, "ui_template", "standard"))
        self.configure(fg_color=self.palette["bg"])
        apply_treeview_style(self, self.palette, self.ui_template)

        self.clipboard_last = ""
        self.quick_download_pending = False
        self.toast = ToastManager(self, self.palette)

        self._build(report)
        self._apply_ui_template()
        self._refresh_queue()
        self.after(100, self._poll)
        self.after(1800, self._check_clipboard)

    # ------------------------------------------------------------------ Layout
    def _build(self, report):
        p = self.palette
        self.grid_columnconfigure(0, weight=1)
        self.grid_rowconfigure(3, weight=1)

        # Row 0: Top Header Bar
        self.header = ctk.CTkFrame(self, fg_color=p["surface"], corner_radius=0)
        self.header.grid(row=0, column=0, sticky="ew")
        self.header.grid_columnconfigure(1, weight=1)

        brand = ctk.CTkFrame(self.header, fg_color="transparent")
        brand.grid(row=0, column=0, padx=(16, 12), pady=11)
        self.brand_badge = ctk.CTkLabel(brand, text="▶", width=28, height=28, corner_radius=7, fg_color=p["accent"], text_color="#ffffff", font=("Segoe UI", 12, "bold"))
        self.brand_badge.pack(side="left", padx=(0, 8))
        self.brand_label = ctk.CTkLabel(brand, text="YT SWISS KNIFE", text_color=p["text"], font=("Segoe UI", 16, "bold"))
        self.brand_label.pack(side="left")

        omnibox = ctk.CTkFrame(self.header, fg_color="transparent")
        omnibox.grid(row=0, column=1, sticky="ew", padx=6, pady=9)
        omnibox.grid_columnconfigure(0, weight=1)
        self.url = ctk.CTkEntry(
            omnibox,
            placeholder_text="Paste a channel, playlist, video URL, or search phrase",
            height=36,
            corner_radius=8,
            fg_color=p["surface_alt"],
            border_color=p["border"],
            text_color=p["text"],
            font=("Segoe UI", 12),
        )
        self.url.grid(row=0, column=0, sticky="ew", padx=(0, 6))
        self.url.bind("<Return>", lambda _e: self._fetch())
        self.clear_url_btn = ctk.CTkButton(
            omnibox,
            text="✕",
            width=32,
            height=36,
            corner_radius=8,
            fg_color=p["surface_alt"],
            hover_color=p["surface_hover"],
            text_color=p["text_muted"],
            command=lambda: self.url.delete(0, "end"),
        )
        self.clear_url_btn.grid(row=0, column=1, padx=(0, 6))
        self.fetch_button = ctk.CTkButton(
            omnibox,
            text="Fetch",
            command=self._fetch,
            width=86,
            height=36,
            corner_radius=8,
            fg_color=p["accent"],
            hover_color=p["accent_hover"],
            text_color="#ffffff",
            font=("Segoe UI", 12, "bold"),
        )
        self.fetch_button.grid(row=0, column=2, padx=(0, 4))
        self.stop_button = ctk.CTkButton(
            omnibox,
            text="Stop",
            command=self._stop_fetch,
            width=66,
            height=36,
            corner_radius=8,
            fg_color=p["secondary"],
            hover_color=p["danger_hover"],
            text_color=p["text_muted"],
            state="disabled",
        )
        self.stop_button.grid(row=0, column=3)

        right_head = ctk.CTkFrame(self.header, fg_color="transparent")
        right_head.grid(row=0, column=2, padx=(8, 16), pady=9)
        self.save_bookmark_button = ctk.CTkButton(right_head, text="★ Save", width=72, height=34, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._save_bookmark)
        self.save_bookmark_button.pack(side="left", padx=3)
        self.bookmarks_button = ctk.CTkButton(right_head, text="Bookmarks", width=92, height=34, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._open_bookmarks)
        self.bookmarks_button.pack(side="left", padx=3)
        self.settings_button = ctk.CTkButton(right_head, text="Settings", width=82, height=34, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._open_settings)
        self.settings_button.pack(side="left", padx=3)
        self.pro_mode = ctk.BooleanVar(value=self.settings.pro_mode)
        self.pro_switch = ctk.CTkSwitch(right_head, text="Pro", variable=self.pro_mode, command=self._toggle_pro, progress_color=p["accent"], text_color=p["text"], font=("Segoe UI", 12, "bold"))
        self.pro_switch.pack(side="left", padx=(8, 0))

        # Row 1: Navigation & Telemetry Strip
        self.nav_strip = ctk.CTkFrame(self, fg_color="transparent")
        self.nav_strip.grid(row=1, column=0, sticky="ew", padx=16, pady=(9, 4))

        self.nav = SegmentedNav(
            self.nav_strip,
            [("explorer", "Explorer"), ("queue", "Queue & History"), ("analytics", "Analytics")],
            p,
            self._switch_view,
        )
        self.nav.pack(side="left")

        telemetry = ctk.CTkFrame(self.nav_strip, fg_color="transparent")
        telemetry.pack(side="right")
        self.pill_engine = StatusPill(telemetry, f"yt-dlp {self._version()}", p["success"], p)
        self.pill_engine.pack(side="left", padx=4)
        self.pill_js = StatusPill(telemetry, "JS", p["success"] if report.deno_ready else p["warning"], p)
        self.pill_js.pack(side="left", padx=4)
        self.pill_ffmpeg = StatusPill(telemetry, "ffmpeg", p["success"] if report.ffmpeg_ready else p["warning"], p)
        self.pill_ffmpeg.pack(side="left", padx=4)
        self.repair_button = ctk.CTkButton(
            telemetry,
            text="Verify / Repair",
            width=106,
            height=26,
            corner_radius=12,
            fg_color=p["secondary"],
            hover_color=p["secondary_hover"],
            text_color=p["text"],
            font=("Segoe UI", 11),
            command=self._repair,
        )
        self.repair_button.pack(side="left", padx=(6, 0))

        # Row 2: Clipboard Detection Banner (hidden until triggered)
        self.clipboard_banner = ctk.CTkFrame(self, fg_color=p["banner_bg"], border_width=1, border_color=p["info"], corner_radius=10)
        self.clipboard_label = ctk.CTkLabel(self.clipboard_banner, text="Link detected in clipboard", text_color=p["text"], font=("Segoe UI", 12), anchor="w")
        self.clipboard_label.pack(side="left", fill="x", expand=True, padx=12, pady=7)
        self.clipboard_fetch_button = ctk.CTkButton(self.clipboard_banner, text="Fetch", width=72, height=28, fg_color=p["accent"], hover_color=p["accent_hover"], text_color="#ffffff", command=self._fetch_clipboard)
        self.clipboard_fetch_button.pack(side="left", padx=4, pady=5)
        self.clipboard_quick_button = ctk.CTkButton(self.clipboard_banner, text="Quick Download", width=116, height=28, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._quick_download_clipboard)
        self.clipboard_quick_button.pack(side="left", padx=4, pady=5)
        self.clipboard_dismiss_button = ctk.CTkButton(self.clipboard_banner, text="✕", width=30, height=28, fg_color="transparent", hover_color=p["surface_hover"], text_color=p["text_muted"], command=self.clipboard_banner.grid_remove)
        self.clipboard_dismiss_button.pack(side="left", padx=(2, 8), pady=5)

        # Row 3: Stacked Workspace Container — all 3 views gridded ONCE for instant tkraise() switching!
        self.workspace = ctk.CTkFrame(self, fg_color=p["bg"])
        self.workspace.grid(row=3, column=0, sticky="nsew", padx=16, pady=(4, 8))
        self.workspace.grid_rowconfigure(0, weight=1)
        self.workspace.grid_columnconfigure(0, weight=1)

        self.explorer_view = ctk.CTkFrame(self.workspace, fg_color=p["bg"], corner_radius=0)
        self.queue_view = ctk.CTkFrame(self.workspace, fg_color=p["bg"], corner_radius=0)
        self.analytics_view = ctk.CTkFrame(self.workspace, fg_color=p["bg"], corner_radius=0)

        for view in (self.analytics_view, self.queue_view, self.explorer_view):
            view.grid(row=0, column=0, sticky="nsew")

        self._build_explorer(self.explorer_view)
        self._build_queue_view(self.queue_view)
        self._build_analytics_view(self.analytics_view)
        self.explorer_view.tkraise()

        # Row 4: Bottom Status & Live Progress Strip
        self.statusbar = ctk.CTkFrame(self, fg_color=p["surface"], corner_radius=0, height=34)
        self.statusbar.grid(row=4, column=0, sticky="ew")
        self.statusbar.grid_columnconfigure(0, weight=1)
        self.status = ctk.StringVar(value={
            "up_to_date": "Ready — dependencies verified",
            "updated": "Ready — engine updated",
            "installed": "Ready — dependencies installed",
            "offline": "Ready — offline mode",
        }.get(report.status, "Ready"))
        if not report.ffmpeg_ready:
            self.status.set("Ready — ffmpeg unavailable; progressive downloads remain available")
        self.status_label = ctk.CTkLabel(self.statusbar, textvariable=self.status, text_color=p["text_muted"], font=("Segoe UI", 11), anchor="w")
        self.status_label.grid(row=0, column=0, sticky="ew", padx=16, pady=6)
        self.progress_bar = ctk.CTkProgressBar(self.statusbar, width=210, height=7, corner_radius=4, fg_color=p["surface_alt"], progress_color=p["accent"])
        self.progress_bar.set(0)
        self.progress_bar.grid(row=0, column=1, padx=(8, 16), pady=8)

        # Keyboard shortcuts
        self.bind("<Control-z>", self._undo_remove)
        self.bind("<Control-a>", self._shortcut_select_all)
        self.bind("<Delete>", self._shortcut_delete)
        self._apply_translations()
        self._update_empty_state()

    def _build_explorer(self, parent):
        p = self.palette
        parent.grid_columnconfigure(0, weight=1)
        parent.grid_rowconfigure(1, weight=1)

        # Top Filter & Selection Strip
        self.filter_bar = ctk.CTkFrame(parent, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=10)
        self.filter_bar.grid(row=0, column=0, sticky="ew", pady=(0, 8))

        self.filter = ctk.CTkEntry(self.filter_bar, placeholder_text="Filter titles or channels", width=210, height=30, corner_radius=8, fg_color=p["surface_alt"], border_color=p["border"], text_color=p["text"])
        self.filter.pack(side="left", padx=(10, 8), pady=6)
        self.filter.bind("<KeyRelease>", self._schedule_filter)

        self.dur_nav = SegmentedNav(
            self.filter_bar,
            [("all", "All"), ("short", "< 5m"), ("medium", "5–20m"), ("long", "> 20m")],
            p,
            self._set_duration_filter,
        )
        self.dur_nav.pack(side="left", padx=(0, 8), pady=4)

        self.content_tab = ctk.CTkOptionMenu(
            self.filter_bar,
            values=["Videos", "Shorts", "Live", "All"],
            width=102,
            height=30,
            fg_color=p["surface_alt"],
            button_color=p["secondary"],
            button_hover_color=p["secondary_hover"],
            text_color=p["text"],
        )
        self.content_tab.set("All")
        self.content_tab.pack(side="left", padx=(0, 8), pady=6)

        self.select_all_button = ctk.CTkButton(self.filter_bar, text="Select All", width=82, height=30, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._select_all_filtered)
        self.select_all_button.pack(side="left", padx=3, pady=6)
        self.clear_sel_button = ctk.CTkButton(self.filter_bar, text="Clear", width=62, height=30, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._clear_selection)
        self.clear_sel_button.pack(side="left", padx=3, pady=6)

        self.selection_summary = ctk.StringVar(value="0 selected")
        self.selection_badge = ctk.CTkLabel(self.filter_bar, textvariable=self.selection_summary, fg_color=p["pill_bg"], text_color=p["text_muted"], corner_radius=12, padx=10, height=26, font=("Segoe UI", 11))
        self.selection_badge.pack(side="right", padx=10, pady=6)

        # Split Body: Table (Left) + Inspector (Right)
        self.explorer_body = ctk.CTkFrame(parent, fg_color="transparent")
        self.explorer_body.grid(row=1, column=0, sticky="nsew")
        self.explorer_body.grid_columnconfigure(0, weight=1)
        self.explorer_body.grid_columnconfigure(1, weight=0)
        self.explorer_body.grid_rowconfigure(0, weight=1)

        self.table_card = ctk.CTkFrame(self.explorer_body, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=12)
        self.table_card.grid(row=0, column=0, sticky="nsew", padx=(0, 10))
        self.table_card.grid_rowconfigure(0, weight=1)
        self.table_card.grid_columnconfigure(0, weight=1)

        self.tree = ttk.Treeview(self.table_card, columns=("select", "title", "channel", "views", "duration"), show="headings", selectmode="browse", style="YSK.Treeview")
        configure_tree_tags(self.tree, p)
        for col, title, width, anchor in (
            ("select", "✓", 44, "center"),
            ("title", "Title", 430, "w"),
            ("channel", "Channel", 175, "w"),
            ("views", "Views", 100, "e"),
            ("duration", "Duration", 86, "e"),
        ):
            self.tree.heading(col, text=title, command=lambda c=col: self._sort(c))
            self.tree.column(col, width=width, anchor=anchor, stretch=(col == "title"))
        self.tree.grid(row=0, column=0, sticky="nsew", padx=(6, 0), pady=6)
        scroll = ttk.Scrollbar(self.table_card, orient="vertical", command=self.tree.yview, style="YSK.Vertical.TScrollbar")
        scroll.grid(row=0, column=1, sticky="ns", padx=(0, 4), pady=6)
        self.tree.configure(yscrollcommand=scroll.set)
        self.tree.bind("<<TreeviewSelect>>", self._select)
        self.tree.bind("<Button-1>", self._toggle_row)
        self.tree.bind("<Double-1>", self._open_focused_in_browser)
        self.tree.bind("<space>", self._toggle_focused_space)

        # Empty-state overlay inside table card
        self.empty_state = ctk.CTkFrame(self.table_card, fg_color=p["surface"])
        self.empty_icon = ctk.CTkLabel(self.empty_state, text="▶", width=48, height=48, corner_radius=14, fg_color=p["accent_soft"], text_color=p["accent"], font=("Segoe UI", 20, "bold"))
        self.empty_icon.pack(pady=(0, 12))
        self.empty_title = ctk.CTkLabel(self.empty_state, text="Ready to explore YouTube", text_color=p["text"], font=("Segoe UI", 16, "bold"))
        self.empty_title.pack(pady=(0, 6))
        self.empty_sub = ctk.CTkLabel(
            self.empty_state,
            text="Paste a channel, playlist, video link, or search phrase above — or import a .txt URL list.",
            text_color=p["text_muted"],
            font=("Segoe UI", 12),
            wraplength=420,
            justify="center",
        )
        self.empty_sub.pack(pady=(0, 14))
        self.empty_import_btn = ctk.CTkButton(self.empty_state, text="Import URLs (.txt)", width=150, height=34, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._import_urls)
        self.empty_import_btn.pack()

        # Context menu (includes inspector actions too so Focus / Wide Table mode has full access!)
        self.menu = tk.Menu(self, tearoff=False)
        self.menu.add_command(label="Download Selected", command=self._download_selected_or_focused)
        self.menu.add_command(label="⬇ Download All", command=self._download_all)
        self.menu.add_separator()
        self.menu.add_command(label="Open in Browser", command=self._open_focused_in_browser)
        self.menu.add_command(label="Copy URL", command=self._copy_focused_url)
        self.menu.add_command(label="Copy Title", command=self._copy_focused_title)
        self.menu.add_separator()
        self.menu.add_command(label="✨ AI Summary", command=self._ai_summary)
        self.menu.add_command(label="Save HD Thumbnail", command=self._save_thumbnail)
        self.menu.add_command(label="Transcript (.txt)", command=lambda: self._save_transcript("txt"))
        self.menu.add_command(label="Subtitles (.srt)", command=lambda: self._save_transcript("srt"))
        self.menu.add_command(label="Export Comments", command=self._export_comments)
        self.menu.add_separator()
        self.menu.add_command(label="Export List", command=self._export)
        self.menu.add_command(label="Remove", command=self._remove_selected)
        self.tree.bind("<Button-3>", self._context_menu)

        # Right Inspector Card
        self.side_card = ctk.CTkFrame(self.explorer_body, width=308, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=12)
        self.side_card.grid(row=0, column=1, sticky="nsew")
        self.side_card.grid_propagate(False)

        self.thumb_box = ctk.CTkFrame(self.side_card, fg_color=p["surface_alt"], corner_radius=10, height=164)
        self.thumb_box.pack(fill="x", padx=12, pady=(12, 10))
        self.thumb_box.pack_propagate(False)
        self.thumb = ctk.CTkLabel(self.thumb_box, text="Select a video", text_color=p["text_muted"], font=("Segoe UI", 12))
        self.thumb.pack(fill="both", expand=True)

        self.inspector_title = ctk.CTkLabel(self.side_card, text="No video selected", text_color=p["text"], font=("Segoe UI", 13, "bold"), wraplength=278, justify="left", anchor="w")
        self.inspector_title.pack(fill="x", padx=14, pady=(0, 4))
        self.inspector = ctk.CTkLabel(self.side_card, text="Video details appear here", text_color=p["text_muted"], font=("Segoe UI", 11), wraplength=278, justify="left", anchor="nw")
        self.inspector.pack(fill="both", expand=True, padx=14, pady=(0, 10))

        self.ai_summary_button = ctk.CTkButton(self.side_card, text="✨ AI Summary", height=34, corner_radius=8, fg_color=p["accent"], hover_color=p["accent_hover"], text_color="#ffffff", font=("Segoe UI", 12, "bold"), command=self._ai_summary)
        self.ai_summary_button.pack(fill="x", padx=12, pady=(0, 8))

        grid_btns = ctk.CTkFrame(self.side_card, fg_color="transparent")
        grid_btns.pack(fill="x", padx=12, pady=(0, 8))
        grid_btns.grid_columnconfigure(0, weight=1)
        grid_btns.grid_columnconfigure(1, weight=1)
        self.save_thumb_button = ctk.CTkButton(grid_btns, text="HD Thumbnail", height=32, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._save_thumbnail)
        self.save_thumb_button.grid(row=0, column=0, sticky="ew", padx=(0, 4), pady=(0, 6))
        self.comments_button = ctk.CTkButton(grid_btns, text="Comments", height=32, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._export_comments)
        self.comments_button.grid(row=0, column=1, sticky="ew", padx=(4, 0), pady=(0, 6))
        self.transcript_txt_button = ctk.CTkButton(grid_btns, text="Text (.txt)", height=32, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=lambda: self._save_transcript("txt"))
        self.transcript_txt_button.grid(row=1, column=0, sticky="ew", padx=(0, 4))
        self.subtitles_srt_button = ctk.CTkButton(grid_btns, text="SRT (.srt)", height=32, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=lambda: self._save_transcript("srt"))
        self.subtitles_srt_button.grid(row=1, column=1, sticky="ew", padx=(4, 0))

        self.open_browser_button = ctk.CTkButton(self.side_card, text="Open in Browser ↗", height=30, corner_radius=8, fg_color="transparent", border_width=1, border_color=p["border"], hover_color=p["surface_hover"], text_color=p["text_muted"], command=self._open_focused_in_browser)
        self.open_browser_button.pack(fill="x", padx=12, pady=(0, 12))

        # Bottom Action Dock
        self.dock = ctk.CTkFrame(parent, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=12)
        self.dock.grid(row=2, column=0, sticky="ew", pady=(8, 0))

        actions = ctk.CTkFrame(self.dock, fg_color="transparent")
        actions.pack(fill="x", padx=10, pady=8)

        self.download_selected_button = ctk.CTkButton(actions, text="Download Selected", height=36, corner_radius=8, fg_color=p["accent"], hover_color=p["accent_hover"], text_color="#ffffff", font=("Segoe UI", 12, "bold"), command=self._download_selected)
        self.download_selected_button.pack(side="left", padx=(0, 6))
        self.download_all_button = ctk.CTkButton(actions, text="⬇ Download All", height=36, corner_radius=8, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._download_all)
        self.download_all_button.pack(side="left", padx=(0, 8))

        self.preset = ctk.CTkOptionMenu(
            actions,
            values=PRESET_VALUES,
            height=36,
            fg_color=p["surface_alt"],
            button_color=p["secondary"],
            button_hover_color=p["secondary_hover"],
            text_color=p["text"],
        )
        default_preset = LEGACY_PRESET_MAP.get(self.settings.default_preset, self.settings.default_preset)
        self.preset.set(default_preset if default_preset in PRESET_VALUES else PRESET_VALUES[0])
        self.preset.pack(side="left", padx=(0, 8))

        self.batch_srt_button = ctk.CTkButton(actions, text="Batch .srt", width=86, height=34, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=lambda: self._batch_transcripts("srt"))
        self.batch_srt_button.pack(side="right", padx=(4, 0))
        self.batch_txt_button = ctk.CTkButton(actions, text="Batch .txt", width=86, height=34, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=lambda: self._batch_transcripts("txt"))
        self.batch_txt_button.pack(side="right", padx=4)
        self.export_button = ctk.CTkButton(actions, text="Export", width=82, height=34, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._export)
        self.export_button.pack(side="right", padx=4)
        self.import_urls_button = ctk.CTkButton(actions, text="Import URLs", width=98, height=34, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._import_urls)
        self.import_urls_button.pack(side="right", padx=4)

        # Expandable Pro Controls Row
        self.pro_controls = ctk.CTkFrame(self.dock, fg_color=p["surface_alt"], corner_radius=8)
        self.pro_badge = ctk.CTkLabel(self.pro_controls, text="PRO", fg_color=p["accent_soft"], text_color=p["accent"], corner_radius=6, padx=7, font=("Segoe UI", 10, "bold"))
        self.pro_badge.pack(side="left", padx=(10, 8), pady=6)
        self.limit_entry = ctk.CTkEntry(self.pro_controls, placeholder_text="Limit (e.g. 50)", width=110, height=30, fg_color=p["surface"], border_color=p["border"], text_color=p["text"])
        self.limit_entry.pack(side="left", padx=4, pady=6)
        self.deep_scan = ctk.BooleanVar(value=False)
        self.deep_scan_cb = ctk.CTkCheckBox(self.pro_controls, text="Deep scan (views/sizes)", variable=self.deep_scan, fg_color=p["accent"], hover_color=p["accent_hover"], text_color=p["text"])
        self.deep_scan_cb.pack(side="left", padx=10, pady=6)
        self.clip_start_entry = ctk.CTkEntry(self.pro_controls, placeholder_text="Clip start (0:15)", width=124, height=30, fg_color=p["surface"], border_color=p["border"], text_color=p["text"])
        self.clip_start_entry.pack(side="left", padx=4, pady=6)
        self.clip_end_entry = ctk.CTkEntry(self.pro_controls, placeholder_text="Clip end (0:45)", width=124, height=30, fg_color=p["surface"], border_color=p["border"], text_color=p["text"])
        self.clip_end_entry.pack(side="left", padx=4, pady=6)
        if self.settings.pro_mode:
            self.pro_controls.pack(fill="x", padx=10, pady=(0, 8))

    def _build_queue_view(self, parent):
        p = self.palette
        parent.grid_columnconfigure(0, weight=1)
        parent.grid_rowconfigure(2, weight=1)

        kpi_row = ctk.CTkFrame(parent, fg_color="transparent")
        kpi_row.grid(row=0, column=0, sticky="ew", pady=(0, 10))
        for i in range(4):
            kpi_row.grid_columnconfigure(i, weight=1)
        self.kpi_q_active = KpiCard(kpi_row, "Downloading", "0", p, "Active right now", accent="info")
        self.kpi_q_active.grid(row=0, column=0, sticky="ew", padx=(0, 6))
        self.kpi_q_queued = KpiCard(kpi_row, "Queued / Paused", "0", p, "Waiting in queue", accent="warning")
        self.kpi_q_queued.grid(row=0, column=1, sticky="ew", padx=6)
        self.kpi_q_done = KpiCard(kpi_row, "Completed", "0", p, "Saved successfully", accent="success")
        self.kpi_q_done.grid(row=0, column=2, sticky="ew", padx=6)
        self.kpi_q_failed = KpiCard(kpi_row, "Failed / Skipped", "0", p, "Needs retry or archived", accent="danger")
        self.kpi_q_failed.grid(row=0, column=3, sticky="ew", padx=(6, 0))

        self.queue_bar = ctk.CTkFrame(parent, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=10)
        self.queue_bar.grid(row=1, column=0, sticky="ew", pady=(0, 8))
        self.queue_sub_nav = SegmentedNav(self.queue_bar, [("active", "Active Queue"), ("history", "History")], p, self._switch_queue_subtab)
        self.queue_sub_nav.pack(side="left", padx=8, pady=6)

        btn_specs = [
            ("Clear History", self._clear_history, p["danger"], p["danger_hover"], "#ffffff"),
            ("Show in Folder", self._show_folder, p["secondary"], p["secondary_hover"], p["text"]),
            ("Open File", self._open_file, p["secondary"], p["secondary_hover"], p["text"]),
            ("Retry", self._retry_job, p["secondary"], p["secondary_hover"], p["text"]),
            ("Cancel", self._cancel_job, p["secondary"], p["danger_hover"], p["text"]),
            ("Resume", self._resume_job, p["secondary"], p["secondary_hover"], p["text"]),
            ("Pause", self._pause_job, p["secondary"], p["secondary_hover"], p["text"]),
        ]
        self._queue_action_btns = []
        for label, fn, bg, hover, fg in btn_specs:
            btn = ctk.CTkButton(self.queue_bar, text=label, width=96, height=30, fg_color=bg, hover_color=hover, text_color=fg, command=fn)
            btn.pack(side="right", padx=3, pady=7)
            self._queue_action_btns.append(btn)

        self.queue_card = ctk.CTkFrame(parent, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=12)
        self.queue_card.grid(row=2, column=0, sticky="nsew")
        self.queue_card.grid_rowconfigure(0, weight=1)
        self.queue_card.grid_columnconfigure(0, weight=1)

        q_cols = ("status", "title", "progress", "speed", "eta")
        self.queue_tree = ttk.Treeview(self.queue_card, columns=q_cols, show="headings", selectmode="browse", style="YSK.Treeview")
        configure_tree_tags(self.queue_tree, p)
        for col, width in (("status", 110), ("title", 440), ("progress", 90), ("speed", 110), ("eta", 90)):
            self.queue_tree.heading(col, text=col.title())
            self.queue_tree.column(col, width=width, anchor="w", stretch=(col == "title"))

        h_cols = ("status", "title", "file", "completed")
        self.history_tree = ttk.Treeview(self.queue_card, columns=h_cols, show="headings", selectmode="browse", style="YSK.Treeview")
        configure_tree_tags(self.history_tree, p)
        for col, width in (("status", 105), ("title", 320), ("file", 340), ("completed", 160)):
            self.history_tree.heading(col, text=col.title())
            self.history_tree.column(col, width=width, anchor="w", stretch=(col in {"title", "file"}))
        self.history_tree.bind("<Double-1>", lambda _e: self._open_file())

        # Stack both trees ONCE for instant tkraise() switching
        self.history_tree.grid(row=0, column=0, sticky="nsew", padx=(6, 0), pady=6)
        self.queue_tree.grid(row=0, column=0, sticky="nsew", padx=(6, 0), pady=6)
        self.queue_scroll = ttk.Scrollbar(self.queue_card, orient="vertical", command=self.queue_tree.yview, style="YSK.Vertical.TScrollbar")
        self.queue_scroll.grid(row=0, column=1, sticky="ns", padx=(0, 4), pady=6)
        self.queue_tree.configure(yscrollcommand=self.queue_scroll.set)
        self.history_tree.configure(yscrollcommand=self.queue_scroll.set)
        self.queue_tree.tkraise()

    def _build_analytics_view(self, parent):
        p = self.palette
        parent.grid_columnconfigure(0, weight=1)
        parent.grid_rowconfigure(1, weight=1)

        top = ctk.CTkFrame(parent, fg_color="transparent")
        top.grid(row=0, column=0, sticky="ew", pady=(0, 12))
        for i in range(4):
            top.grid_columnconfigure(i, weight=1)
        self.kpi_a_count = KpiCard(top, "Loaded Videos", "0", p, "In current session")
        self.kpi_a_count.grid(row=0, column=0, sticky="ew", padx=(0, 6))
        self.kpi_a_views = KpiCard(top, "Total Views", "0", p, "Across fetched items", accent="accent")
        self.kpi_a_views.grid(row=0, column=1, sticky="ew", padx=6)
        self.kpi_a_avg = KpiCard(top, "Average Views", "0", p, "Median: 0")
        self.kpi_a_avg.grid(row=0, column=2, sticky="ew", padx=6)
        self.kpi_a_time = KpiCard(top, "Total Watch Time", "0:00", p, "Avg duration: —")
        self.kpi_a_time.grid(row=0, column=3, sticky="ew", padx=(6, 0))

        split = ctk.CTkFrame(parent, fg_color="transparent")
        split.grid(row=1, column=0, sticky="nsew")
        split.grid_columnconfigure(0, weight=1)
        split.grid_columnconfigure(1, weight=1)
        split.grid_rowconfigure(0, weight=1)

        # Left: ultra-fast single-canvas keyword bar chart
        self.kw_card = ctk.CTkFrame(split, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=12)
        self.kw_card.grid(row=0, column=0, sticky="nsew", padx=(0, 6))
        self.kw_heading = ctk.CTkLabel(self.kw_card, text="Top Title Keywords", font=("Segoe UI", 14, "bold"), text_color=p["text"], anchor="w")
        self.kw_heading.pack(fill="x", padx=16, pady=(14, 6))
        self.kw_canvas = KeywordBarCanvas(self.kw_card, p)
        self.kw_canvas.pack(fill="both", expand=True, padx=10, pady=(0, 10))

        # Right: fast Treeview leaderboard (zero widget destruction/creation lag!)
        self.top_vid_card = ctk.CTkFrame(split, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=12)
        self.top_vid_card.grid(row=0, column=1, sticky="nsew", padx=(6, 0))
        self.top_vid_card.grid_rowconfigure(1, weight=1)
        self.top_vid_card.grid_columnconfigure(0, weight=1)
        self.top_vid_heading = ctk.CTkLabel(self.top_vid_card, text="Top Videos by Views  (double-click to open)", font=("Segoe UI", 14, "bold"), text_color=p["text"], anchor="w")
        self.top_vid_heading.grid(row=0, column=0, columnspan=2, sticky="ew", padx=16, pady=(14, 6))
        self.top_vid_tree = ttk.Treeview(self.top_vid_card, columns=("rank", "title", "views", "duration"), show="headings", selectmode="browse", style="YSK.Treeview")
        configure_tree_tags(self.top_vid_tree, p)
        for col, label, width, anchor in (("rank", "#", 40, "center"), ("title", "Title", 290, "w"), ("views", "Views", 95, "e"), ("duration", "Time", 72, "e")):
            self.top_vid_tree.heading(col, text=label)
            self.top_vid_tree.column(col, width=width, anchor=anchor, stretch=(col == "title"))
        self.top_vid_tree.grid(row=1, column=0, sticky="nsew", padx=(8, 0), pady=(0, 10))
        tv_scroll = ttk.Scrollbar(self.top_vid_card, orient="vertical", command=self.top_vid_tree.yview, style="YSK.Vertical.TScrollbar")
        tv_scroll.grid(row=1, column=1, sticky="ns", padx=(0, 6), pady=(0, 10))
        self.top_vid_tree.configure(yscrollcommand=tv_scroll.set)
        self.top_vid_tree.bind("<Double-1>", self._open_top_video)

    # -------------------------------------------------------------- Navigation
    def _switch_view(self, key: str):
        view_map = {"explorer": self.explorer_view, "queue": self.queue_view, "analytics": self.analytics_view}
        target = view_map.get(key)
        if target is not None:
            target.tkraise()
        if key == "queue" and self._queue_dirty:
            self._refresh_queue()
        elif key == "analytics" and self._analytics_dirty:
            self._refresh_analytics()

    def _switch_queue_subtab(self, key: str):
        if key == "active":
            self.queue_tree.tkraise()
            self.queue_scroll.configure(command=self.queue_tree.yview)
        else:
            self.history_tree.tkraise()
            self.queue_scroll.configure(command=self.history_tree.yview)

    # -------------------------------------------------- Theme, Template & i18n
    @staticmethod
    def _version():
        return get_engine_version()

    def t(self, key):
        return self.translator.t(key)

    def _apply_ui_template(self):
        tpl = resolve_ui_template(getattr(self.settings, "ui_template", "standard"))
        self.ui_template = tpl
        apply_treeview_style(self, self.palette, tpl)
        px, py = tpl["pad_x"], tpl["pad_y"]
        self.nav_strip.grid_configure(padx=px, pady=(py + 1, 4))
        self.workspace.grid_configure(padx=px, pady=(4, py))
        if tpl["show_inspector"]:
            self.table_card.grid_configure(padx=(0, 10))
            self.side_card.configure(width=tpl["inspector_width"])
            self.side_card.grid(row=0, column=1, sticky="nsew")
            self.thumb_box.configure(height=tpl["thumb_height"])
            wrap = max(210, tpl["inspector_width"] - 30)
            self.inspector_title.configure(wraplength=wrap)
            self.inspector.configure(wraplength=wrap)
        else:
            self.side_card.grid_forget()
            self.table_card.grid_configure(padx=0)

    def _apply_theme(self):
        self.settings.theme = normalize_theme_key(self.settings.theme)
        new_appearance = get_appearance_mode(self.settings.theme)
        if new_appearance != self._appearance_mode:
            self._appearance_mode = new_appearance
            ctk.set_appearance_mode(new_appearance)
        self.palette = resolve_palette(self.settings.theme)
        self.ui_template = resolve_ui_template(getattr(self.settings, "ui_template", "standard"))
        p = self.palette
        self.configure(fg_color=p["bg"])
        apply_treeview_style(self, p, self.ui_template)
        self.toast.apply_palette(p)
        if not hasattr(self, "header"):
            return
        self.workspace.configure(fg_color=p["bg"])
        for view in (self.explorer_view, self.queue_view, self.analytics_view):
            view.configure(fg_color=p["bg"])
        self.header.configure(fg_color=p["surface"])
        self.brand_badge.configure(fg_color=p["accent"])
        self.brand_label.configure(text_color=p["text"])
        self.url.configure(fg_color=p["surface_alt"], border_color=p["border"], text_color=p["text"])
        self.clear_url_btn.configure(fg_color=p["surface_alt"], hover_color=p["surface_hover"], text_color=p["text_muted"])
        self.fetch_button.configure(fg_color=p["accent"], hover_color=p["accent_hover"])
        self.nav.apply_palette(p)
        self.dur_nav.apply_palette(p)
        self.queue_sub_nav.apply_palette(p)
        self.pill_engine.update_state(dot_color=p["success"], palette=p)
        self.pill_js.update_state(dot_color=p["success"] if self._report.deno_ready else p["warning"], palette=p)
        self.pill_ffmpeg.update_state(dot_color=p["success"] if self._report.ffmpeg_ready else p["warning"], palette=p)
        self.statusbar.configure(fg_color=p["surface"])
        self.status_label.configure(text_color=p["text_muted"])
        self.progress_bar.configure(fg_color=p["surface_alt"], progress_color=p["accent"])
        for card in (self.filter_bar, self.table_card, self.side_card, self.dock, self.queue_bar, self.queue_card, self.kw_card, self.top_vid_card):
            card.configure(fg_color=p["surface"], border_color=p["border"])
        self.kw_heading.configure(text_color=p["text"])
        self.top_vid_heading.configure(text_color=p["text"])
        self.kw_canvas.apply_palette(p)
        for btn in (
            self.save_bookmark_button, self.bookmarks_button, self.settings_button, self.repair_button,
            self.select_all_button, self.clear_sel_button, self.save_thumb_button, self.comments_button,
            self.transcript_txt_button, self.subtitles_srt_button, self.download_all_button,
            self.import_urls_button, self.export_button, self.batch_txt_button, self.batch_srt_button,
            self.empty_import_btn, self.clipboard_quick_button,
        ):
            btn.configure(fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"])
        for btn in (self.ai_summary_button, self.download_selected_button, self.clipboard_fetch_button):
            btn.configure(fg_color=p["accent"], hover_color=p["accent_hover"], text_color="#ffffff")
        self.open_browser_button.configure(border_color=p["border"], hover_color=p["surface_hover"], text_color=p["text_muted"])
        if self.stop_button.cget("state") == "disabled":
            self.stop_button.configure(fg_color=p["secondary"], text_color=p["text_muted"])
        for opt in (self.preset, self.content_tab):
            opt.configure(fg_color=p["surface_alt"], button_color=p["secondary"], button_hover_color=p["secondary_hover"], text_color=p["text"])
        for entry in (self.limit_entry, self.clip_start_entry, self.clip_end_entry):
            entry.configure(fg_color=p["surface"], border_color=p["border"], text_color=p["text"])
        self.pro_switch.configure(progress_color=p["accent"], text_color=p["text"])
        self.deep_scan_cb.configure(fg_color=p["accent"], hover_color=p["accent_hover"], text_color=p["text"])
        self.pro_badge.configure(fg_color=p["accent_soft"], text_color=p["accent"])
        for idx, btn in enumerate(self._queue_action_btns):
            if idx == 0:
                btn.configure(fg_color=p["danger"], hover_color=p["danger_hover"], text_color="#ffffff")
            else:
                btn.configure(fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"])
        self.empty_state.configure(fg_color=p["surface"])
        self.empty_icon.configure(fg_color=p["accent_soft"], text_color=p["accent"])
        self.empty_title.configure(text_color=p["text"])
        self.empty_sub.configure(text_color=p["text_muted"])
        self.thumb_box.configure(fg_color=p["surface_alt"])
        self.inspector_title.configure(text_color=p["text"])
        self.inspector.configure(text_color=p["text_muted"])
        self.pro_controls.configure(fg_color=p["surface_alt"])
        self.selection_badge.configure(fg_color=p["pill_bg"], text_color=p["text_muted"])
        self.filter.configure(fg_color=p["surface_alt"], border_color=p["border"], text_color=p["text"])
        self.clipboard_banner.configure(fg_color=p["banner_bg"], border_color=p["info"])
        self.clipboard_label.configure(text_color=p["text"])
        for kpi in (self.kpi_q_active, self.kpi_q_queued, self.kpi_q_done, self.kpi_q_failed, self.kpi_a_count, self.kpi_a_views, self.kpi_a_avg, self.kpi_a_time):
            kpi.apply_palette(p)
        for tree in (self.tree, self.queue_tree, self.history_tree, self.top_vid_tree):
            configure_tree_tags(tree, p)
        self._apply_ui_template()
        self._queue_dirty = True
        self._analytics_dirty = True
        if self.nav.current == "queue":
            self._refresh_queue()
        elif self.nav.current == "analytics":
            self._refresh_analytics()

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
        self.clipboard_fetch_button.configure(text=self.t("fetch"))
        self.clipboard_quick_button.configure(text=self.t("quick_download"))
        self.nav.set_label("explorer", self.t("nav_explorer"))
        self.nav.set_label("analytics", self.t("analytics"))
        self._update_queue_badge()
        self._update_column_headings()
        if self.preview is None:
            self.thumb.configure(text=self.t("select_video"))
            self.inspector.configure(text=self.t("video_details"))
        values = [self.t("videos"), self.t("shorts"), self.t("live"), self.t("all")]
        self.content_tab.configure(values=values)
        self.content_tab.set(self.t("all"))

    def _update_column_headings(self):
        labels = {
            "title": self.t("col_title"),
            "channel": self.t("col_channel"),
            "views": self.t("col_views"),
            "duration": self.t("col_duration"),
        }
        for col, text in labels.items():
            arrow = (" ▼" if self._sort_desc else " ▲") if self._sort_col == col else ""
            self.tree.heading(col, text=text + arrow)

    # -------------------------------------------------------- Progress & Workers
    def _set_progress(self, mode: str, fraction: float = 0.0):
        if mode == "idle":
            if self._progress_mode == "idle":
                return  # Zero redundant CTk canvas redraws while idle!
            if self._progress_mode == "indeterminate":
                self.progress_bar.stop()
            self.progress_bar.configure(mode="determinate")
            self.progress_bar.set(0)
            self._progress_mode = "idle"
        elif mode == "indeterminate":
            if self._progress_mode != "indeterminate":
                self.progress_bar.configure(mode="indeterminate")
                self.progress_bar.start()
                self._progress_mode = "indeterminate"
        elif mode == "determinate":
            if self._progress_mode == "indeterminate":
                self.progress_bar.stop()
            if self._progress_mode != "determinate":
                self.progress_bar.configure(mode="determinate")
                self._progress_mode = "determinate"
            self.progress_bar.set(max(0.0, min(1.0, fraction)))

    def _sync_progress_bar(self):
        if self._busy_tasks > 0:
            self._set_progress("indeterminate")
            return
        active = [j for j in self._jobs_cache.values() if j.get("status") in {"downloading", "processing"}]
        if active:
            avg = sum(float(j.get("progress") or 0.0) for j in active) / (len(active) * 100.0)
            self._set_progress("determinate", avg)
        else:
            self._set_progress("idle")

    def _worker(self, fn, kind):
        self._busy_tasks += 1
        self.status.set("Working…")
        self._sync_progress_bar()
        if kind in {"fetch", "batch_fetch"}:
            self.stop_button.configure(state="normal", fg_color=self.palette["danger"], text_color="#ffffff")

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
            self.stop_button.configure(state="disabled", fg_color=self.palette["secondary"], text_color=self.palette["text_muted"])

    def _fetch(self):
        value = self.url.get().strip()
        if not value:
            return
        try:
            limit = parse_limit(self.limit_entry.get()) if self.settings.pro_mode else None
        except ValueError as exc:
            self.toast.show(str(exc), "error")
            return
        deep = bool(self.deep_scan.get()) if self.settings.pro_mode else False
        tab = {self.t("videos"): "Videos", self.t("shorts"): "Shorts", self.t("live"): "Live", self.t("all"): "All"}.get(self.content_tab.get(), "All")
        self.fetch_stop = threading.Event()
        self.nav.select("explorer")
        self._worker(
            lambda: fetch(value, limit=limit, deep=deep, stop_event=self.fetch_stop, content_tab=tab, settings=self.settings, events=self.events),
            "fetch",
        )

    # ------------------------------------------------------------ Clipboard
    def _check_clipboard(self):
        try:
            if self.settings.clipboard_watcher and self.focus_get() is not None:
                value = self.clipboard_get().strip()
                if value and len(value) < 500 and value != self.clipboard_last and ("http://" in value.lower() or "https://" in value.lower() or value.lower().startswith("www.")):
                    try:
                        normalize_input(value)
                    except ValueError:
                        pass
                    else:
                        self.clipboard_last = value
                        self.detected_clipboard = value
                        preview = value if len(value) <= 68 else value[:65] + "…"
                        self.clipboard_label.configure(text=f"{self.t('clipboard_detected')}:  {preview}")
                        self.clipboard_banner.grid(row=2, column=0, sticky="ew", padx=16, pady=(2, 4))
        except tk.TclError:
            pass
        self.after(1800, self._check_clipboard)

    def _fetch_clipboard(self):
        if getattr(self, "detected_clipboard", None):
            self.url.delete(0, "end")
            self.url.insert(0, self.detected_clipboard)
            self.clipboard_banner.grid_remove()
            self._fetch()

    def _quick_download_clipboard(self):
        self.quick_download_pending = True
        self._fetch_clipboard()

    # -------------------------------------------------------------- Events
    def _repair(self):
        from core.bootstrap import bootstrap
        self._worker(lambda: bootstrap(), "repair")

    def _poll(self):
        processed = False
        queue_dirty = False
        try:
            while True:
                event = self.events.get_nowait()
                processed = True
                if isinstance(event, dict):
                    kind = event.get("type")
                    value = event
                    error = None
                else:
                    kind, value, error = event
                    if kind != "thumbnail":
                        self._busy_tasks = max(0, self._busy_tasks - 1)

                if kind in {"fetch", "batch_fetch"}:
                    self.stop_button.configure(state="disabled", fg_color=self.palette["secondary"], text_color=self.palette["text_muted"])

                if error:
                    if isinstance(error, FetchCancelled):
                        self.quick_download_pending = False
                        self.status.set("Fetch cancelled")
                        self.toast.show("Fetch cancelled", "warning")
                    else:
                        card = classify_error(str(error))
                        self.status.set(card["message"])
                        messagebox.showerror(card["title"], card["message"] + "\n\n" + card["technical"][:900])
                elif kind == "log":
                    msg = value.get("message", "")
                    if msg:
                        self.status.set(msg[:130])
                elif kind == "fetch":
                    self.channel, self.items, _errors = value
                    self._analytics_dirty = True
                    self._render()
                    if self.nav.current == "analytics":
                        self._refresh_analytics()
                    msg = f"Loaded {len(self.items)} video(s)" + (f" ({len(_errors)} warning(s))" if _errors else "")
                    self.status.set(msg)
                    self.toast.show(msg, "success" if self.items else "warning")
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
                    self._analytics_dirty = True
                    self._render()
                    if self.nav.current == "analytics":
                        self._refresh_analytics()
                    msg = f"Imported {len(videos)} video(s) from {len(sources)} URL(s)" + (f" · {len(warnings)} warning(s)" if warnings else "")
                    self.status.set(msg)
                    self.toast.show(msg, "success")
                elif kind == "batch_transcripts":
                    saved, failed = value
                    msg = f"Saved {len(saved)} transcript(s)" + (f" · {len(failed)} failed" if failed else "")
                    self.status.set(msg)
                    self.toast.show(msg, "warning" if failed else "success")
                elif kind == "comments":
                    msg = f"Exported {value[0]} comments to {Path(value[1]).name}"
                    self.status.set(msg)
                    self.toast.show(msg, "success")
                elif kind == "ai_summary":
                    self.status.set("AI summary ready")
                    AiSummaryDialog(self, self._last_summary_title, value, self.palette)
                elif kind == "queue_update":
                    job_data = {k: v for k, v in value.items() if k != "type"}
                    self._jobs_cache[job_data["job_id"]] = job_data
                    queue_dirty = True
                    st = job_data.get("status")
                    if st == "completed":
                        if self.settings.notify_on_complete:
                            try:
                                import winsound
                                winsound.MessageBeep(winsound.MB_OK)
                            except Exception:
                                pass
                        self.toast.show(f"Downloaded: {job_data.get('title', '')[:48]}", "success")
                    elif st == "failed" and job_data.get("error_message"):
                        card = classify_error(job_data["error_message"])
                        self.status.set(f"{card['title']}: {card['message']}")
                        self.toast.show(f"{card['title']} — {job_data.get('title', '')[:40]}", "error")
                    else:
                        pct = f" {job_data.get('progress', 0):.0f}%" if st == "downloading" else ""
                        spd = f" · {job_data.get('speed')}" if job_data.get("speed") else ""
                        eta = f" · ETA {job_data.get('eta')}" if job_data.get("eta") else ""
                        self.status.set(f"Queue ({st}{pct}{spd}{eta}) — {job_data.get('title', '')}")
                elif kind == "queue_cleared":
                    self._jobs_cache = {jid: j for jid, j in self._jobs_cache.items() if j.get("status") in ACTIVE_STATUSES}
                    queue_dirty = True
                    self.status.set("Download history cleared")
                    self.toast.show("Download history cleared", "info")
                elif kind == "export":
                    msg = f"Exported {len(self.visible)} videos"
                    self.status.set(msg)
                    self.toast.show(msg, "success")
                elif kind == "repair":
                    self._report = value
                    p = self.palette
                    self.pill_engine.update_state(text=f"yt-dlp {self._version()}", dot_color=p["success"])
                    self.pill_js.update_state(dot_color=p["success"] if value.deno_ready else p["warning"])
                    self.pill_ffmpeg.update_state(dot_color=p["success"] if value.ffmpeg_ready else p["warning"])
                    msg = "Dependencies verified" if value.ffmpeg_ready else "ffmpeg unavailable; progressive downloads remain available"
                    self.status.set(f"Ready — {msg}")
                    self.toast.show(msg, "success" if value.ffmpeg_ready else "warning")
                elif kind == "thumbnail":
                    item, token, image = value
                    photo = ImageTk.PhotoImage(image)
                    self._set_thumb(item, token, photo)
                elif kind == "thumbnail_saved":
                    msg = f"Thumbnail saved: {Path(value).name}"
                    self.status.set(msg)
                    self.toast.show(msg, "success")
                elif kind == "transcript":
                    msg = f"Transcript saved: {Path(value).name}"
                    self.status.set(msg)
                    self.toast.show(msg, "success")
        except queue.Empty:
            pass

        if queue_dirty:
            self._queue_dirty = True
            self._update_queue_badge()
            if self.nav.current == "queue":
                self._refresh_queue()
        if processed:
            self._sync_progress_bar()
        self.after(100, self._poll)

    # ------------------------------------------------------- Explorer Logic
    def _schedule_filter(self, _event=None):
        if self._filter_after:
            self.after_cancel(self._filter_after)
        self._filter_after = self.after(110, self._run_debounced_filter)

    def _run_debounced_filter(self):
        self._filter_after = None
        self._render()

    def _set_duration_filter(self, key: str):
        self._duration_filter = key
        self._render()

    def _matches_duration(self, item) -> bool:
        if self._duration_filter == "all":
            return True
        if item.duration is None:
            return False
        sec = int(item.duration)
        if self._duration_filter == "short":
            return sec < 300
        if self._duration_filter == "medium":
            return 300 <= sec <= 1200
        return sec > 1200

    def _update_empty_state(self):
        if self.items:
            self.empty_state.place_forget()
        else:
            self.empty_state.place(relx=0.5, rely=0.5, anchor="center")

    def _update_selection_summary(self):
        selected = [item for item in self.items if item.selected]
        known = [item.filesize_approx for item in selected if item.filesize_approx]
        estimate = f" · ~{sum(known) / 1_000_000_000:.2f} GB" if known else ""
        self.selection_summary.set(f"{len(selected)} selected{estimate}")

    def _render(self):
        key = self.filter.get().strip().casefold() if hasattr(self, "filter") else ""
        self.visible = [
            i for i in self.items
            if (not key or key in i.title.casefold() or key in i.channel.casefold()) and self._matches_duration(i)
        ]
        self.tree.delete(*self.tree.get_children())
        for i, item in enumerate(self.visible):
            views_str = f"{item.views:,}" if item.views is not None else "—"
            tag = "even" if i % 2 else "odd"
            self.tree.insert("", "end", iid=str(i), tags=(tag,), values=("☑" if item.selected else "☐", item.title, item.channel, views_str, self._duration(item.duration)))
        self._update_selection_summary()
        self._update_empty_state()

    def _toggle_pro(self):
        self.settings.pro_mode = bool(self.pro_mode.get())
        self.store.save_settings(self.settings)
        if self.settings.pro_mode:
            self.pro_controls.pack(fill="x", padx=10, pady=(0, 8))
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

    def _toggle_focused_space(self, _event=None):
        rows = self.tree.selection()
        if not rows:
            return
        row = rows[0]
        idx = int(row)
        if idx < len(self.visible):
            item = self.visible[idx]
            item.selected = not item.selected
            self.tree.set(row, "select", "☑" if item.selected else "☐")
            self._update_selection_summary()
        return "break"

    def _shortcut_select_all(self, _event=None):
        focused = self.focus_get()
        if isinstance(focused, (tk.Entry, tk.Text)) or self.nav.current != "explorer":
            return
        self._select_all_filtered()
        return "break"

    def _shortcut_delete(self, _event=None):
        focused = self.focus_get()
        if isinstance(focused, (tk.Entry, tk.Text)) or self.nav.current != "explorer":
            return
        self._remove_selected()
        return "break"

    def _context_menu(self, event):
        row = self.tree.identify_row(event.y)
        if row:
            self.tree.selection_set(row)
            self._select(None)
        self.menu.tk_popup(event.x_root, event.y_root)

    def _open_focused_in_browser(self, _event=None):
        if self.preview and self.preview.url:
            webbrowser.open(self.preview.url)

    def _copy_focused_url(self):
        if self.preview and self.preview.url:
            self.clipboard_clear()
            self.clipboard_append(self.preview.url)
            self.toast.show("URL copied to clipboard", "info")

    def _copy_focused_title(self):
        if self.preview and self.preview.title:
            self.clipboard_clear()
            self.clipboard_append(self.preview.title)
            self.toast.show("Title copied to clipboard", "info")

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
            self.inspector_title.configure(text="No video selected")
            self.inspector.configure(text=self.t("video_details"))
        self._analytics_dirty = True
        self._render()
        self.toast.show(f"Removed {len(removed)} item(s) — Ctrl+Z to undo", "info")

    def _undo_remove(self, _event=None):
        if self.removed_stack:
            restored = self.removed_stack.pop()
            self.items.extend(restored)
            self._analytics_dirty = True
            self._render()
            self.status.set("Removed video(s) restored")
            self.toast.show(f"Restored {len(restored)} item(s)", "info")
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
        if not self.ui_template["show_inspector"]:
            views_str = f"{item.views:,}" if item.views is not None else "—"
            self.status.set(f"{item.title}  ·  {item.channel or '—'}  ·  {views_str} views  ·  {self._duration(item.duration)}")
            return
        views_str = f"{item.views:,}" if item.views is not None else "—"
        self.inspector_title.configure(text=item.title)
        self.inspector.configure(text=f"Channel:  {item.channel or '—'}\nViews:  {views_str}\nDuration:  {self._duration(item.duration)}\nType:  {item.media_type}")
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
            w = max(210, self.ui_template["inspector_width"] - 28)
            h = max(120, self.ui_template["thumb_height"] - 4)
            image.thumbnail((w, h))
            self.events.put(("thumbnail", (item, token, image.copy()), None))
        except Exception:
            pass

    def _set_thumb(self, item, token, photo):
        if token == self.preview_token and self.preview is item:
            self.thumb.configure(image=photo, text="")
            self.thumb.image = photo

    # ------------------------------------------------------- Video Actions
    def _save_thumbnail(self):
        item = self.preview
        if not item or (not item.thumbnail_url and not item.video_id):
            self.toast.show("Select a video first", "info")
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
            self.toast.show("Select a video first", "info")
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
                self.toast.show("Import up to 100 URLs at a time", "error")
                return
            if not urls:
                self.toast.show("No URLs found in that file", "warning")
                return
        except OSError as exc:
            self.toast.show(str(exc), "error")
            return
        self.fetch_stop = threading.Event()
        self.nav.select("explorer")
        self._worker(lambda: fetch_many(urls, limit=25, stop_event=self.fetch_stop, settings=self.settings, events=self.events), "batch_fetch")

    def _batch_transcripts(self, fmt):
        selected = [x for x in self.items if x.selected]
        if not selected:
            self.toast.show("Check one or more videos in the list first", "info")
            return
        folder = filedialog.askdirectory(initialdir=self.settings.default_download_dir)
        if folder:
            self._worker(lambda: export_transcripts(selected, folder, fmt, self.settings.preferred_sub_langs, settings=self.settings), "batch_transcripts")

    def _export_comments(self):
        item = self.preview
        if not item:
            self.toast.show("Select a video first", "info")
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
            self.toast.show("Select a video first", "info")
            return
        if self.settings.ai_provider not in {"gemini", "ollama"}:
            self.toast.show("Choose Gemini or Ollama in Settings → AI Summary first", "warning")
            return
        self._last_summary_title = item.title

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

    # ------------------------------------------------------- Bookmarks & Settings
    def _save_bookmark(self):
        url = self.url.get().strip()
        if not url:
            self.toast.show("Enter or fetch a channel URL first", "info")
            return
        name = (self.channel.name if self.channel else "") or url
        entries = self.bookmarks if isinstance(self.bookmarks, list) else []
        entries = [x for x in entries if not (isinstance(x, dict) and x.get("url") == url)]
        entries.append({"name": name, "url": url})
        self.bookmarks = entries
        self.store.save_bookmarks(entries)
        self.status.set("Channel saved to bookmarks")
        self.toast.show(f"Saved bookmark: {name[:40]}", "success")

    def _open_bookmarks(self):
        def load_url(u):
            self.url.delete(0, "end")
            self.url.insert(0, u)

        def fetch_url(u):
            load_url(u)
            self._fetch()

        def delete_idx(i):
            if isinstance(self.bookmarks, list) and 0 <= i < len(self.bookmarks):
                self.bookmarks.pop(i)
                self.store.save_bookmarks(self.bookmarks)

        BookmarksDialog(self, self.bookmarks, self.palette, load_url, fetch_url, delete_idx)

    def _open_settings(self):
        def on_saved():
            self.preset.set(self.settings.default_preset if self.settings.default_preset in PRESET_VALUES else PRESET_VALUES[0])
            self.download_queue.resize(self.settings.max_concurrent_downloads)
            self.download_queue.set_settings(self.settings)
            self.translator.language = self.settings.language
            self._apply_theme()
            self._apply_translations()
            self.store.save_settings(self.settings)
            self.status.set("Settings saved")
            self.toast.show("Settings applied", "success")

        SettingsDialog(
            self,
            self.settings,
            self.store.data,
            self.palette,
            on_saved,
            on_archive_cleared=lambda: self.toast.show("Download archive cleared", "info"),
        )

    # -------------------------------------------------------- Sorting & Downloads
    def _sort(self, column):
        key = {
            "title": lambda x: x.title.casefold(),
            "channel": lambda x: x.channel.casefold(),
            "views": lambda x: x.views if x.views is not None else -1,
            "duration": lambda x: x.duration if x.duration is not None else -1,
        }.get(column)
        if not key:
            return
        if self._sort_col == column:
            self._sort_desc = not self._sort_desc
        else:
            self._sort_col = column
            self._sort_desc = column in {"views", "duration"}
        self.items.sort(key=key, reverse=self._sort_desc)
        self._update_column_headings()
        self._render()

    def _download(self, items):
        if not items:
            self.toast.show("Select one or more videos first", "info")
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
                self.toast.show("Enter valid clip start and end times (end > start)", "error")
                return
        if preset == "Clip to GIF" and (clip_start is None or clip_end is None):
            self.toast.show("Enable Pro mode and enter clip start & end times for GIFs", "warning")
            return
        ids = self.download_queue.enqueue(items, dest, quality=quality, clip_start=clip_start, clip_end=clip_end, format_ext="gif" if preset == "Clip to GIF" else "mp4")
        self.status.set(f"Queued {len(ids)} download(s)")
        self.toast.show(f"Queued {len(ids)} download(s)", "info")
        self.nav.select("queue")
        self.queue_sub_nav.select("active")

    def _open_queue(self):
        self.nav.select("queue")

    @staticmethod
    def _sync_tree(tree: ttk.Treeview, rows: list[tuple[str, tuple, tuple]]):
        selected = tree.selection()
        wanted_ids = [iid for iid, _, _ in rows]
        wanted_set = set(wanted_ids)
        for existing in list(tree.get_children()):
            if existing not in wanted_set:
                tree.delete(existing)
        for idx, (iid, values, tags) in enumerate(rows):
            if tree.exists(iid):
                tree.item(iid, values=values, tags=tags)
            else:
                tree.insert("", idx, iid=iid, values=values, tags=tags)
        if selected and selected[0] in wanted_set:
            tree.selection_set(selected[0])

    def _update_queue_badge(self):
        active_n = sum(1 for j in self._jobs_cache.values() if j.get("status") in ACTIVE_STATUSES)
        base = self.t("queue_history")
        self.nav.set_label("queue", f"{base} ({active_n})" if active_n else base)

    def _refresh_queue(self):
        self._queue_dirty = False
        jobs = sorted(self._jobs_cache.values(), key=lambda j: j.get("created_at") or "", reverse=True)
        active_rows = []
        history_rows = []
        n_downloading = n_queued = n_completed = n_failed = 0
        for job in jobs:
            jid = job["job_id"]
            st = job.get("status", "queued")
            status_tag = f"status_{st}"
            if st in ACTIVE_STATUSES:
                if st in {"downloading", "processing"}:
                    n_downloading += 1
                else:
                    n_queued += 1
                row_tag = "even" if len(active_rows) % 2 else "odd"
                active_rows.append((jid, (st, job["title"], f"{job.get('progress', 0):.0f}%", job.get("speed", ""), job.get("eta", "")), (row_tag, status_tag)))
            else:
                if st == "completed":
                    n_completed += 1
                else:
                    n_failed += 1
                row_tag = "even" if len(history_rows) % 2 else "odd"
                history_rows.append((jid, (st, job["title"], job.get("filepath") or job.get("error_message") or "", (job.get("completed_at") or "")[:19].replace("T", " ")), (row_tag, status_tag)))

        self.kpi_q_active.set_values(str(n_downloading))
        self.kpi_q_queued.set_values(str(n_queued))
        self.kpi_q_done.set_values(str(n_completed))
        self.kpi_q_failed.set_values(str(n_failed))
        self._sync_tree(self.queue_tree, active_rows)
        self._sync_tree(self.history_tree, history_rows)
        self._update_queue_badge()

    def _selected_job_id(self):
        current = self.queue_sub_nav.current
        primary = self.queue_tree if current == "active" else self.history_tree
        secondary = self.history_tree if current == "active" else self.queue_tree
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
        if not self.visible:
            self.toast.show("Load videos first before exporting", "info")
            return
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

    # ----------------------------------------------------------- Analytics View
    def _open_top_video(self, _event=None):
        sel = self.top_vid_tree.selection()
        if sel:
            url = self._top_ranked_urls.get(sel[0])
            if url:
                webbrowser.open(url)

    def _refresh_analytics(self):
        self._analytics_dirty = False
        result = summarize(self.items)
        self.kpi_a_count.set_values(f"{result['count']:,}", f"{len(self.visible):,} matching filter")
        self.kpi_a_views.set_values(f"{result['total_views']:,}", "Total views")
        avg_v = f"{result['average_views']:,.0f}" if result["average_views"] is not None else "—"
        med_v = f"{result['median_views']:,.0f}" if result["median_views"] is not None else "—"
        self.kpi_a_avg.set_values(avg_v, f"Median: {med_v}")
        avg_d = self._duration(result["average_duration"]) if result["average_duration"] is not None else "—"
        self.kpi_a_time.set_values(self._duration(result["total_watch_seconds"]), f"Avg length: {avg_d}")

        self.kw_canvas.set_data(result["top_keywords"], self.palette)

        self.top_vid_tree.delete(*self.top_vid_tree.get_children())
        self._top_ranked_urls.clear()
        ranked = sorted(self.items, key=lambda x: x.views if x.views is not None else -1, reverse=True)[:15]
        for rank, item in enumerate(ranked, 1):
            iid = f"top_{rank}"
            tag = "even" if rank % 2 == 0 else "odd"
            views_str = f"{item.views:,}" if item.views is not None else "—"
            self.top_vid_tree.insert("", "end", iid=iid, tags=(tag,), values=(f"#{rank}", item.title, views_str, self._duration(item.duration)))
            self._top_ranked_urls[iid] = item.url

    def close(self):
        try:
            if self.fetch_stop:
                self.fetch_stop.set()
            if self._filter_after:
                self.after_cancel(self._filter_after)
            self.toast.dismiss()
            self.download_queue.close()
            self.store.save_settings(self.settings)
            self.store.save_bookmarks(self.bookmarks or [])
        finally:
            self.destroy()
