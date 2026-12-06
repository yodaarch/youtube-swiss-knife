"""Clean modal dialogs for Settings, Bookmarks, and AI Summaries."""
from __future__ import annotations

import os
from pathlib import Path
from tkinter import filedialog, messagebox
import customtkinter as ctk
from ui.components import SegmentedNav

PRESET_VALUES = ["1080p MP4", "Best Available", "Compact 480p", "Clip to GIF"]
LEGACY_PRESET_MAP = {"1080p": "1080p MP4", "best": "Best Available", "480p": "Compact 480p", "gif": "Clip to GIF"}


class SettingsDialog(ctk.CTkToplevel):
    """Tabbed Settings dialog with a pinned Save/Cancel footer."""

    def __init__(self, parent, settings, data_dir: Path, palette: dict[str, str], on_save, on_archive_cleared=None):
        super().__init__(parent)
        self.title("Settings — YouTube Swiss Knife")
        self.geometry("660x600")
        self.minsize(600, 520)
        self.transient(parent)
        self.grab_set()
        self.configure(fg_color=palette["bg"])
        self._palette = palette
        self._settings = settings
        self._data_dir = Path(data_dir)
        self._on_save = on_save
        self._on_archive_cleared = on_archive_cleared

        p = palette
        header = ctk.CTkFrame(self, fg_color=p["surface"], corner_radius=0, border_width=0)
        header.pack(fill="x")
        ctk.CTkLabel(header, text="Settings", font=("Segoe UI", 17, "bold"), text_color=p["text"]).pack(side="left", padx=20, pady=(14, 10))
        self._nav = SegmentedNav(
            header,
            [("general", "General"), ("downloads", "Downloads"), ("network", "Network & Auth"), ("ai", "AI Summary")],
            p,
            self._switch_tab,
        )
        self._nav.pack(side="right", padx=16, pady=(10, 10))

        self._body = ctk.CTkFrame(self, fg_color="transparent")
        self._body.pack(fill="both", expand=True, padx=16, pady=(12, 8))
        self._tabs: dict[str, ctk.CTkScrollableFrame] = {}
        for key in ("general", "downloads", "network", "ai"):
            frame = ctk.CTkScrollableFrame(self._body, fg_color="transparent")
            self._tabs[key] = frame

        self._build_general(self._tabs["general"])
        self._build_downloads(self._tabs["downloads"])
        self._build_network(self._tabs["network"])
        self._build_ai(self._tabs["ai"])

        footer = ctk.CTkFrame(self, fg_color=p["surface"], corner_radius=0)
        footer.pack(fill="x", side="bottom")
        ctk.CTkButton(
            footer,
            text="Save Settings",
            width=130,
            height=34,
            fg_color=p["accent"],
            hover_color=p["accent_hover"],
            text_color="#ffffff",
            font=("Segoe UI", 12, "bold"),
            command=self._save,
        ).pack(side="right", padx=(8, 16), pady=12)
        ctk.CTkButton(
            footer,
            text="Cancel",
            width=90,
            height=34,
            fg_color=p["secondary"],
            hover_color=p["secondary_hover"],
            text_color=p["text"],
            command=self.destroy,
        ).pack(side="right", padx=4, pady=12)

        self._switch_tab("general")

    def _switch_tab(self, key: str):
        for name, frame in self._tabs.items():
            if name == key:
                frame.pack(fill="both", expand=True)
            else:
                frame.pack_forget()

    def _card(self, parent, title: str):
        p = self._palette
        card = ctk.CTkFrame(parent, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=12)
        card.pack(fill="x", pady=(0, 12))
        ctk.CTkLabel(card, text=title, font=("Segoe UI", 12, "bold"), text_color=p["text"], anchor="w").pack(fill="x", padx=14, pady=(12, 6))
        inner = ctk.CTkFrame(card, fg_color="transparent")
        inner.pack(fill="x", padx=14, pady=(0, 12))
        return inner

    def _entry(self, parent, label: str, value: str, placeholder: str = "", show: str = ""):
        p = self._palette
        ctk.CTkLabel(parent, text=label, text_color=p["text_muted"], font=("Segoe UI", 11), anchor="w").pack(fill="x", pady=(6, 2))
        kwargs = {"fg_color": p["surface_alt"], "border_color": p["border"], "text_color": p["text"], "height": 34}
        if placeholder:
            kwargs["placeholder_text"] = placeholder
        if show:
            kwargs["show"] = show
        entry = ctk.CTkEntry(parent, **kwargs)
        entry.pack(fill="x", pady=(0, 2))
        if value:
            entry.insert(0, value)
        return entry

    def _option(self, parent, label: str, values: list[str], current: str):
        p = self._palette
        ctk.CTkLabel(parent, text=label, text_color=p["text_muted"], font=("Segoe UI", 11), anchor="w").pack(fill="x", pady=(6, 2))
        menu = ctk.CTkOptionMenu(
            parent,
            values=values,
            fg_color=p["surface_alt"],
            button_color=p["secondary"],
            button_hover_color=p["secondary_hover"],
            text_color=p["text"],
            height=34,
        )
        menu.set(current if current in values else values[0])
        menu.pack(anchor="w", pady=(0, 2))
        return menu

    def _build_general(self, parent):
        p = self._palette
        s = self._settings

        appearance = self._card(parent, "Appearance & Language")
        row = ctk.CTkFrame(appearance, fg_color="transparent")
        row.pack(fill="x")
        col1 = ctk.CTkFrame(row, fg_color="transparent")
        col1.pack(side="left", fill="x", expand=True, padx=(0, 8))
        col2 = ctk.CTkFrame(row, fg_color="transparent")
        col2.pack(side="left", fill="x", expand=True, padx=(8, 0))
        self.theme_opt = self._option(col1, "Theme", ["dark", "light", "system"], s.theme)
        self.lang_opt = self._option(col2, "Language", ["en", "fr", "ar"], s.language)

        paths = self._card(parent, "Default Storage & Export")
        ctk.CTkLabel(paths, text="Default download folder", text_color=p["text_muted"], font=("Segoe UI", 11), anchor="w").pack(fill="x", pady=(2, 2))
        frow = ctk.CTkFrame(paths, fg_color="transparent")
        frow.pack(fill="x", pady=(0, 6))
        self.folder_entry = ctk.CTkEntry(frow, fg_color=p["surface_alt"], border_color=p["border"], text_color=p["text"], height=34)
        self.folder_entry.pack(side="left", fill="x", expand=True, padx=(0, 8))
        self.folder_entry.insert(0, s.default_download_dir)

        def browse_dir():
            val = filedialog.askdirectory(initialdir=self.folder_entry.get() or None)
            if val:
                self.folder_entry.delete(0, "end")
                self.folder_entry.insert(0, val)

        ctk.CTkButton(frow, text="Browse", width=86, height=34, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=browse_dir).pack(side="right")

        prow = ctk.CTkFrame(paths, fg_color="transparent")
        prow.pack(fill="x")
        p1 = ctk.CTkFrame(prow, fg_color="transparent")
        p1.pack(side="left", fill="x", expand=True, padx=(0, 8))
        p2 = ctk.CTkFrame(prow, fg_color="transparent")
        p2.pack(side="left", fill="x", expand=True, padx=(8, 0))
        cur_preset = LEGACY_PRESET_MAP.get(s.default_preset, s.default_preset)
        self.preset_opt = self._option(p1, "Default download preset", PRESET_VALUES, cur_preset)
        self.export_opt = self._option(p2, "Default export format", ["csv", "json", "txt", "md"], s.default_export_format)
        self.include_titles_var = ctk.BooleanVar(value=s.include_titles_on_export)
        ctk.CTkCheckBox(paths, text="Include titles in .txt exports", variable=self.include_titles_var, fg_color=p["accent"], hover_color=p["accent_hover"]).pack(anchor="w", pady=(8, 0))

        behavior = self._card(parent, "Desktop Behavior")
        self.clipboard_var = ctk.BooleanVar(value=s.clipboard_watcher)
        self.notify_var = ctk.BooleanVar(value=s.notify_on_complete)
        ctk.CTkCheckBox(behavior, text="Detect video/channel links copied to clipboard", variable=self.clipboard_var, fg_color=p["accent"], hover_color=p["accent_hover"]).pack(anchor="w", pady=(2, 6))
        ctk.CTkCheckBox(behavior, text="Play chime when a download completes", variable=self.notify_var, fg_color=p["accent"], hover_color=p["accent_hover"]).pack(anchor="w", pady=(0, 2))

    def _build_downloads(self, parent):
        p = self._palette
        s = self._settings

        perf = self._card(parent, "Concurrency & Reliability")
        row = ctk.CTkFrame(perf, fg_color="transparent")
        row.pack(fill="x")
        c1 = ctk.CTkFrame(row, fg_color="transparent")
        c1.pack(side="left", fill="x", expand=True, padx=(0, 6))
        c2 = ctk.CTkFrame(row, fg_color="transparent")
        c2.pack(side="left", fill="x", expand=True, padx=6)
        c3 = ctk.CTkFrame(row, fg_color="transparent")
        c3.pack(side="left", fill="x", expand=True, padx=(6, 0))
        self.workers_opt = self._option(c1, "Concurrent downloads", ["1", "2", "3"], str(s.max_concurrent_downloads))
        self.fragments_entry = self._entry(c2, "Concurrent fragments", str(s.concurrent_fragments))
        self.retries_entry = self._entry(c3, "Retry count", str(s.retries))

        embed = self._card(parent, "Post-Processing & Metadata")
        self.chapters_var = ctk.BooleanVar(value=s.embed_chapters)
        self.split_var = ctk.BooleanVar(value=s.split_chapters)
        self.metadata_var = ctk.BooleanVar(value=s.embed_metadata)
        self.thumbnail_var = ctk.BooleanVar(value=s.embed_thumbnail)
        self.subtitles_var = ctk.BooleanVar(value=s.embed_subtitles)
        for text, var in (
            ("Embed chapters", self.chapters_var),
            ("Split into separate chapter files", self.split_var),
            ("Embed video metadata", self.metadata_var),
            ("Embed cover thumbnail", self.thumbnail_var),
            ("Download & embed subtitles", self.subtitles_var),
        ):
            ctk.CTkCheckBox(embed, text=text, variable=var, fg_color=p["accent"], hover_color=p["accent_hover"]).pack(anchor="w", pady=3)

        self.audio_opt = self._option(embed, "Preferred audio language", ["default", "en", "fr", "ar", "es", "de", "ja"], s.preferred_audio_lang)
        self.sub_langs_entry = self._entry(embed, "Subtitle languages (comma separated)", ", ".join(s.preferred_sub_langs))

        sb = self._card(parent, "SponsorBlock")
        self.sponsor_opt = self._option(sb, "SponsorBlock mode", ["off", "mark", "remove"], s.sponsorblock_mode)
        self.sponsor_cats_entry = self._entry(sb, "Categories (comma separated)", ", ".join(s.sponsorblock_categories or ["sponsor"]))

        naming = self._card(parent, "Filename Template & Duplicate Archive")
        self.template_entry = self._entry(naming, "Filename template", s.filename_template)
        self._preview_lbl = ctk.CTkLabel(
            naming,
            text="Preview: " + s.filename_template.replace("%(title)s", "Video Title").replace("%(id)s", "abc123").replace("%(ext)s", "mp4"),
            text_color=p["text_muted"],
            font=("Segoe UI", 11),
            anchor="w",
        )
        self._preview_lbl.pack(fill="x", pady=(2, 8))
        self.template_entry.bind(
            "<KeyRelease>",
            lambda _e: self._preview_lbl.configure(
                text="Preview: " + self.template_entry.get().replace("%(title)s", "Video Title").replace("%(id)s", "abc123").replace("%(ext)s", "mp4")
            ),
        )
        self.archive_var = ctk.BooleanVar(value=s.use_download_archive)
        ctk.CTkCheckBox(naming, text="Skip videos already recorded in download archive", variable=self.archive_var, fg_color=p["accent"], hover_color=p["accent_hover"]).pack(anchor="w", pady=(0, 8))
        arow = ctk.CTkFrame(naming, fg_color="transparent")
        arow.pack(fill="x")

        def open_archive():
            path = self._data_dir / "archive.txt"
            if not path.exists():
                path.touch()
            os.startfile(str(path))

        def reset_archive():
            if messagebox.askyesno("Reset download archive", "Clear the duplicate-skip archive? Existing files will not be removed."):
                (self._data_dir / "archive.txt").write_text("", encoding="utf-8")
                if self._on_archive_cleared:
                    self._on_archive_cleared()

        ctk.CTkButton(arow, text="Open Archive", width=120, height=30, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=open_archive).pack(side="left", padx=(0, 8))
        ctk.CTkButton(arow, text="Reset Archive", width=120, height=30, fg_color=p["danger"], hover_color=p["danger_hover"], text_color="#ffffff", command=reset_archive).pack(side="left")

    def _build_network(self, parent):
        p = self._palette
        s = self._settings

        cookies = self._card(parent, "Authentication Cookies")
        ctk.CTkLabel(
            cookies,
            text="Required only for private, age-restricted, or members-only videos.",
            text_color=p["text_muted"],
            font=("Segoe UI", 11),
            anchor="w",
        ).pack(fill="x", pady=(0, 4))
        self.cookie_opt = self._option(cookies, "Cookie source", ["none", "chrome", "firefox", "edge", "brave", "file"], s.cookie_source)
        ctk.CTkLabel(cookies, text="cookies.txt file (used when source is 'file')", text_color=p["text_muted"], font=("Segoe UI", 11), anchor="w").pack(fill="x", pady=(8, 2))
        crow = ctk.CTkFrame(cookies, fg_color="transparent")
        crow.pack(fill="x")
        self.cookie_entry = ctk.CTkEntry(crow, placeholder_text="Path to cookies.txt", fg_color=p["surface_alt"], border_color=p["border"], text_color=p["text"], height=34)
        self.cookie_entry.pack(side="left", fill="x", expand=True, padx=(0, 8))
        self.cookie_entry.insert(0, s.cookie_file_path)

        def browse_cookie():
            val = filedialog.askopenfilename(filetypes=[("Cookie files", "*.txt"), ("All files", "*.*")])
            if val:
                self.cookie_entry.delete(0, "end")
                self.cookie_entry.insert(0, val)

        ctk.CTkButton(crow, text="Choose File", width=105, height=34, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=browse_cookie).pack(side="right")

        net = self._card(parent, "Proxy")
        self.proxy_entry = self._entry(net, "HTTP / SOCKS proxy URL (optional)", s.proxy_url, placeholder="e.g. socks5://127.0.0.1:1080")

    def _build_ai(self, parent):
        p = self._palette
        s = self._settings

        provider_card = self._card(parent, "Transcript Summarization Provider")
        ctk.CTkLabel(
            provider_card,
            text="Transcripts are sent only when you click AI Summary. Ollama keeps everything local.",
            text_color=p["text_muted"],
            font=("Segoe UI", 11),
            anchor="w",
        ).pack(fill="x", pady=(0, 4))
        self.ai_provider_opt = self._option(provider_card, "Active provider", ["none", "gemini", "ollama"], s.ai_provider)

        gem = self._card(parent, "Gemini (Cloud)")
        self.gemini_key_entry = self._entry(gem, "Gemini API key", s.gemini_api_key, placeholder="Paste your API key", show="●")
        self.gemini_model_entry = self._entry(gem, "Gemini model", s.gemini_model, placeholder="gemini-3.8-flash")

        oll = self._card(parent, "Ollama (Local)")
        self.ollama_url_entry = self._entry(oll, "Ollama server URL", s.ollama_url, placeholder="http://localhost:11434")
        self.ollama_model_entry = self._entry(oll, "Ollama model", s.ollama_model, placeholder="llama3.2")

    def _save(self):
        try:
            retry_count = max(0, int(self.retries_entry.get()))
            fragment_count = max(1, min(16, int(self.fragments_entry.get())))
        except ValueError:
            messagebox.showerror("Invalid setting", "Retry and fragment counts must be whole numbers.")
            return

        s = self._settings
        s.default_download_dir = self.folder_entry.get().strip() or s.default_download_dir
        s.theme = self.theme_opt.get()
        s.language = self.lang_opt.get()
        s.default_preset = self.preset_opt.get()
        s.default_export_format = self.export_opt.get()
        s.include_titles_on_export = bool(self.include_titles_var.get())
        s.clipboard_watcher = bool(self.clipboard_var.get())
        s.notify_on_complete = bool(self.notify_var.get())
        s.max_concurrent_downloads = int(self.workers_opt.get())
        s.retries = retry_count
        s.concurrent_fragments = fragment_count
        s.use_download_archive = bool(self.archive_var.get())
        s.sponsorblock_mode = self.sponsor_opt.get()
        s.sponsorblock_categories = [v.strip() for v in self.sponsor_cats_entry.get().split(",") if v.strip()]
        s.embed_chapters = bool(self.chapters_var.get())
        s.split_chapters = bool(self.split_var.get())
        s.embed_metadata = bool(self.metadata_var.get())
        s.embed_thumbnail = bool(self.thumbnail_var.get())
        s.embed_subtitles = bool(self.subtitles_var.get())
        s.preferred_audio_lang = self.audio_opt.get()
        s.preferred_sub_langs = [v.strip() for v in self.sub_langs_entry.get().split(",") if v.strip()]
        s.filename_template = self.template_entry.get().strip() or s.filename_template
        s.cookie_source = self.cookie_opt.get()
        s.cookie_file_path = self.cookie_entry.get().strip()
        s.proxy_url = self.proxy_entry.get().strip()
        s.ai_provider = self.ai_provider_opt.get()
        s.gemini_api_key = self.gemini_key_entry.get().strip()
        s.gemini_model = self.gemini_model_entry.get().strip() or "gemini-3.8-flash"
        s.ollama_url = self.ollama_url_entry.get().strip() or "http://localhost:11434"
        s.ollama_model = self.ollama_model_entry.get().strip() or "llama3.2"

        self._on_save()
        self.destroy()


class BookmarksDialog(ctk.CTkToplevel):
    """Searchable card list of saved channels and playlists."""

    def __init__(self, parent, bookmarks: list, palette: dict[str, str], on_load, on_fetch, on_delete):
        super().__init__(parent)
        self.title("Saved Bookmarks")
        self.geometry("580x460")
        self.minsize(480, 360)
        self.transient(parent)
        self.configure(fg_color=palette["bg"])
        self._palette = palette
        self._bookmarks = bookmarks
        self._on_load = on_load
        self._on_fetch = on_fetch
        self._on_delete = on_delete

        p = palette
        top = ctk.CTkFrame(self, fg_color=p["surface"], corner_radius=0)
        top.pack(fill="x")
        ctk.CTkLabel(top, text="Saved Channels & Playlists", font=("Segoe UI", 15, "bold"), text_color=p["text"]).pack(side="left", padx=16, pady=12)
        self._search = ctk.CTkEntry(top, placeholder_text="Search bookmarks…", width=210, height=32, fg_color=p["surface_alt"], border_color=p["border"], text_color=p["text"])
        self._search.pack(side="right", padx=16, pady=10)
        self._search.bind("<KeyRelease>", lambda _e: self._render())

        self._list = ctk.CTkScrollableFrame(self, fg_color="transparent")
        self._list.pack(fill="both", expand=True, padx=14, pady=12)
        self._render()

    def _render(self):
        p = self._palette
        for child in self._list.winfo_children():
            child.destroy()
        query = self._search.get().strip().casefold()
        shown = 0
        for idx, row in enumerate(self._bookmarks):
            if isinstance(row, str):
                name = url = row
            else:
                name = row.get("name") or row.get("title") or row.get("url", "")
                url = row.get("url", "")
            if query and query not in name.casefold() and query not in url.casefold():
                continue
            shown += 1
            card = ctk.CTkFrame(self._list, fg_color=p["surface"], border_width=1, border_color=p["border"], corner_radius=10)
            card.pack(fill="x", pady=4)
            info = ctk.CTkFrame(card, fg_color="transparent")
            info.pack(side="left", fill="both", expand=True, padx=12, pady=8)
            ctk.CTkLabel(info, text=name, font=("Segoe UI", 12, "bold"), text_color=p["text"], anchor="w").pack(fill="x")
            ctk.CTkLabel(info, text=url[:70] + ("…" if len(url) > 70 else ""), font=("Segoe UI", 10), text_color=p["text_muted"], anchor="w").pack(fill="x")

            btns = ctk.CTkFrame(card, fg_color="transparent")
            btns.pack(side="right", padx=10, pady=8)
            ctk.CTkButton(btns, text="Fetch", width=64, height=30, fg_color=p["accent"], hover_color=p["accent_hover"], text_color="#ffffff", command=lambda u=url: (self._on_fetch(u), self.destroy())).pack(side="left", padx=3)
            ctk.CTkButton(btns, text="Load", width=60, height=30, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=lambda u=url: (self._on_load(u), self.destroy())).pack(side="left", padx=3)
            ctk.CTkButton(btns, text="✕", width=32, height=30, fg_color="transparent", hover_color=p["danger"], text_color=p["text_muted"], command=lambda i=idx: self._remove(i)).pack(side="left", padx=(3, 0))

        if shown == 0:
            ctk.CTkLabel(self._list, text="No saved bookmarks found." if self._bookmarks else "No saved channels yet.\nClick ★ Save after loading a channel or playlist.", text_color=p["text_muted"], font=("Segoe UI", 12), justify="center").pack(pady=40)

    def _remove(self, idx: int):
        self._on_delete(idx)
        self._render()


class AiSummaryDialog(ctk.CTkToplevel):
    """Readable AI Summary viewer with one-click Copy and Save Markdown actions."""

    def __init__(self, parent, title: str, text: str, palette: dict[str, str]):
        super().__init__(parent)
        self.title("AI Summary")
        self.geometry("740x580")
        self.minsize(520, 400)
        self.transient(parent)
        self.configure(fg_color=palette["bg"])
        self._text = text
        self._title = title

        p = palette
        top = ctk.CTkFrame(self, fg_color=p["surface"], corner_radius=0)
        top.pack(fill="x")
        ctk.CTkLabel(top, text=f"✨ AI Summary — {title[:55]}{'…' if len(title) > 55 else ''}", font=("Segoe UI", 14, "bold"), text_color=p["text"], anchor="w").pack(side="left", fill="x", expand=True, padx=16, pady=12)

        self._copy_btn = ctk.CTkButton(top, text="Copy", width=82, height=30, fg_color=p["secondary"], hover_color=p["secondary_hover"], text_color=p["text"], command=self._copy)
        self._copy_btn.pack(side="right", padx=(4, 14), pady=10)
        ctk.CTkButton(top, text="Save .md", width=86, height=30, fg_color=p["accent"], hover_color=p["accent_hover"], text_color="#ffffff", command=self._save).pack(side="right", padx=4, pady=10)

        box = ctk.CTkTextbox(self, wrap="word", fg_color=p["surface"], border_width=1, border_color=p["border"], text_color=p["text"], font=("Segoe UI", 12), corner_radius=12)
        box.pack(fill="both", expand=True, padx=16, pady=14)
        box.insert("1.0", text)
        box.configure(state="disabled")

    def _copy(self):
        self.clipboard_clear()
        self.clipboard_append(self._text)
        self._copy_btn.configure(text="Copied ✓")
        self.after(1500, lambda: self._copy_btn.configure(text="Copy") if self._copy_btn.winfo_exists() else None)

    def _save(self):
        safe = "".join(c if c.isalnum() or c in " -_" else "_" for c in (self._title or "summary")).strip()[:80] or "summary"
        path = filedialog.asksaveasfilename(defaultextension=".md", initialfile=f"{safe}_summary.md", filetypes=[("Markdown", "*.md"), ("Text", "*.txt")])
        if path:
            Path(path).write_text(f"# {self._title}\n\n{self._text}\n", encoding="utf-8")
