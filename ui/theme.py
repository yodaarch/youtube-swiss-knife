"""Theme presets, UI layout templates, and ttk styling."""
from __future__ import annotations

import tkinter as tk
from tkinter import ttk
import customtkinter as ctk

THEME_PRESETS: dict[str, dict[str, str]] = {
    "obsidian": {
        "label": "Obsidian Red",
        "appearance": "Dark",
        "bg": "#0b0d12",
        "surface": "#141821",
        "surface_alt": "#1b202d",
        "surface_hover": "#242b3c",
        "border": "#272e40",
        "text": "#f0f6fc",
        "text_muted": "#8b949e",
        "accent": "#e53935",
        "accent_hover": "#ff4d4a",
        "accent_soft": "#2e1719",
        "secondary": "#212736",
        "secondary_hover": "#2e364a",
        "success": "#3fb950",
        "warning": "#d29922",
        "danger": "#b62324",
        "danger_hover": "#da3633",
        "info": "#4493f8",
        "row_odd": "#141821",
        "row_even": "#181d28",
        "row_selected": "#381c20",
        "heading_bg": "#10131b",
        "pill_bg": "#1a1f2c",
        "banner_bg": "#152238",
        "toast_bg": "#1c2230",
    },
    "midnight": {
        "label": "Midnight Blue",
        "appearance": "Dark",
        "bg": "#090d16",
        "surface": "#111827",
        "surface_alt": "#1a2335",
        "surface_hover": "#243047",
        "border": "#26334d",
        "text": "#f1f5f9",
        "text_muted": "#94a3b8",
        "accent": "#3b82f6",
        "accent_hover": "#60a5fa",
        "accent_soft": "#172554",
        "secondary": "#1e293b",
        "secondary_hover": "#2c3b54",
        "success": "#22c55e",
        "warning": "#eab308",
        "danger": "#dc2626",
        "danger_hover": "#ef4444",
        "info": "#38bdf8",
        "row_odd": "#111827",
        "row_even": "#151f32",
        "row_selected": "#1e3a5f",
        "heading_bg": "#0d1320",
        "pill_bg": "#172033",
        "banner_bg": "#14243e",
        "toast_bg": "#192338",
    },
    "emerald": {
        "label": "Emerald Dark",
        "appearance": "Dark",
        "bg": "#09100e",
        "surface": "#111b18",
        "surface_alt": "#182622",
        "surface_hover": "#21332e",
        "border": "#243a34",
        "text": "#ecfdf5",
        "text_muted": "#8aa89f",
        "accent": "#10b981",
        "accent_hover": "#34d399",
        "accent_soft": "#0e3026",
        "secondary": "#1b2a25",
        "secondary_hover": "#263b34",
        "success": "#34d399",
        "warning": "#f59e0b",
        "danger": "#dc2626",
        "danger_hover": "#ef4444",
        "info": "#38bdf8",
        "row_odd": "#111b18",
        "row_even": "#15211d",
        "row_selected": "#153d31",
        "heading_bg": "#0d1513",
        "pill_bg": "#162420",
        "banner_bg": "#112b26",
        "toast_bg": "#162621",
    },
    "violet": {
        "label": "Violet Studio",
        "appearance": "Dark",
        "bg": "#0d0b14",
        "surface": "#161322",
        "surface_alt": "#201c31",
        "surface_hover": "#2b2642",
        "border": "#302a4a",
        "text": "#f5f3ff",
        "text_muted": "#a199bf",
        "accent": "#8b5cf6",
        "accent_hover": "#a78bfa",
        "accent_soft": "#281d45",
        "secondary": "#231e36",
        "secondary_hover": "#312b4a",
        "success": "#34d399",
        "warning": "#fbbf24",
        "danger": "#e11d48",
        "danger_hover": "#f43f5e",
        "info": "#60a5fa",
        "row_odd": "#161322",
        "row_even": "#1b172a",
        "row_selected": "#35265c",
        "heading_bg": "#110f1c",
        "pill_bg": "#1d192e",
        "banner_bg": "#211c3d",
        "toast_bg": "#201b33",
    },
    "amber": {
        "label": "Amber Carbon",
        "appearance": "Dark",
        "bg": "#0e0d0b",
        "surface": "#181614",
        "surface_alt": "#23201c",
        "surface_hover": "#302b25",
        "border": "#36312a",
        "text": "#faf7f2",
        "text_muted": "#a69d90",
        "accent": "#f59e0b",
        "accent_hover": "#fbbf24",
        "accent_soft": "#38280e",
        "secondary": "#26221e",
        "secondary_hover": "#363029",
        "success": "#4ade80",
        "warning": "#fbbf24",
        "danger": "#dc2626",
        "danger_hover": "#ef4444",
        "info": "#60a5fa",
        "row_odd": "#181614",
        "row_even": "#1e1b18",
        "row_selected": "#423115",
        "heading_bg": "#13110f",
        "pill_bg": "#211e1a",
        "banner_bg": "#2e2412",
        "toast_bg": "#24201b",
    },
    "light": {
        "label": "Daylight Red",
        "appearance": "Light",
        "bg": "#f3f5f9",
        "surface": "#ffffff",
        "surface_alt": "#eef1f6",
        "surface_hover": "#e2e7f0",
        "border": "#d0d7de",
        "text": "#1f2328",
        "text_muted": "#59636e",
        "accent": "#d32f2f",
        "accent_hover": "#e53935",
        "accent_soft": "#fdeaea",
        "secondary": "#e6eaf1",
        "secondary_hover": "#d7dde8",
        "success": "#1a7f37",
        "warning": "#9a6700",
        "danger": "#cf222e",
        "danger_hover": "#a40e26",
        "info": "#0969da",
        "row_odd": "#ffffff",
        "row_even": "#f6f8fb",
        "row_selected": "#fde2e2",
        "heading_bg": "#eef1f6",
        "pill_bg": "#e9edf4",
        "banner_bg": "#dbeafe",
        "toast_bg": "#ffffff",
    },
    "frost": {
        "label": "Nordic Frost",
        "appearance": "Light",
        "bg": "#eef2f7",
        "surface": "#ffffff",
        "surface_alt": "#e6edf5",
        "surface_hover": "#d9e3f0",
        "border": "#cbd5e1",
        "text": "#0f172a",
        "text_muted": "#475569",
        "accent": "#2563eb",
        "accent_hover": "#3b82f6",
        "accent_soft": "#dbeafe",
        "secondary": "#e2e8f0",
        "secondary_hover": "#cbd5e1",
        "success": "#15803d",
        "warning": "#b45309",
        "danger": "#dc2626",
        "danger_hover": "#b91c1c",
        "info": "#0284c7",
        "row_odd": "#ffffff",
        "row_even": "#f8fafc",
        "row_selected": "#dbeafe",
        "heading_bg": "#e6edf5",
        "pill_bg": "#e2e8f0",
        "banner_bg": "#dbeafe",
        "toast_bg": "#ffffff",
    },
}

LEGACY_THEME_MAP = {"dark": "obsidian"}

UI_TEMPLATES: dict[str, dict] = {
    "standard": {
        "label": "Standard Studio",
        "description": "Balanced table + right inspector panel + spacious rows.",
        "rowheight": 32,
        "font_size": 10,
        "show_inspector": True,
        "inspector_width": 308,
        "thumb_height": 164,
        "pad_x": 16,
        "pad_y": 8,
    },
    "compact": {
        "label": "Compact / Dense",
        "description": "Tighter rows & slim inspector — fits ~40% more videos on screen.",
        "rowheight": 25,
        "font_size": 9,
        "show_inspector": True,
        "inspector_width": 262,
        "thumb_height": 134,
        "pad_x": 10,
        "pad_y": 4,
    },
    "focus": {
        "label": "Focus / Wide Table",
        "description": "Full-width video list without the side panel for max clarity & speed.",
        "rowheight": 30,
        "font_size": 10,
        "show_inspector": False,
        "inspector_width": 0,
        "thumb_height": 160,
        "pad_x": 14,
        "pad_y": 6,
    },
}

FILENAME_TEMPLATE_PRESETS: list[tuple[str, str]] = [
    ("Title [ID] (Default)", "%(title)s [%(id)s].%(ext)s"),
    ("Clean Title", "%(title)s.%(ext)s"),
    ("Date - Title [ID]", "%(upload_date)s - %(title)s [%(id)s].%(ext)s"),
    ("Channel - Title [ID]", "%(channel)s - %(title)s [%(id)s].%(ext)s"),
    ("Playlist # - Title", "%(playlist_index)02d - %(title)s [%(id)s].%(ext)s"),
]


def normalize_theme_key(theme_name: str) -> str:
    key = (theme_name or "obsidian").lower()
    key = LEGACY_THEME_MAP.get(key, key)
    if key == "system" or key in THEME_PRESETS:
        return key
    return "obsidian"


def get_appearance_mode(theme_name: str) -> str:
    key = normalize_theme_key(theme_name)
    if key == "system":
        return "System"
    return THEME_PRESETS[key]["appearance"]


def resolve_palette(theme_name: str) -> dict[str, str]:
    key = normalize_theme_key(theme_name)
    if key == "system":
        actual = "obsidian" if ctk.get_appearance_mode().lower() == "dark" else "light"
        return dict(THEME_PRESETS[actual])
    return dict(THEME_PRESETS[key])


def resolve_ui_template(name: str) -> dict:
    key = (name or "standard").lower()
    return dict(UI_TEMPLATES.get(key, UI_TEMPLATES["standard"]))


def apply_treeview_style(root: tk.Misc, palette: dict[str, str], template: dict | None = None) -> None:
    tpl = template or UI_TEMPLATES["standard"]
    style = ttk.Style(root)
    try:
        style.theme_use("clam")
    except tk.TclError:
        pass
    style.configure(
        "YSK.Treeview",
        background=palette["surface"],
        foreground=palette["text"],
        fieldbackground=palette["surface"],
        rowheight=tpl["rowheight"],
        borderwidth=0,
        relief="flat",
        font=("Segoe UI", tpl["font_size"]),
    )
    style.map(
        "YSK.Treeview",
        background=[("selected", palette["row_selected"])],
        foreground=[("selected", palette["text"])],
    )
    style.configure(
        "YSK.Treeview.Heading",
        background=palette["heading_bg"],
        foreground=palette["text_muted"],
        relief="flat",
        borderwidth=0,
        padding=(8, 6),
        font=("Segoe UI", 9, "bold"),
    )
    style.map(
        "YSK.Treeview.Heading",
        background=[("active", palette["surface_alt"])],
        foreground=[("active", palette["text"])],
    )
    style.configure(
        "YSK.Vertical.TScrollbar",
        background=palette["surface_alt"],
        troughcolor=palette["surface"],
        bordercolor=palette["surface"],
        arrowcolor=palette["text_muted"],
        relief="flat",
    )
    style.map(
        "YSK.Vertical.TScrollbar",
        background=[("active", palette["surface_hover"])],
    )


def configure_tree_tags(tree: ttk.Treeview, palette: dict[str, str]) -> None:
    tree.tag_configure("odd", background=palette["row_odd"], foreground=palette["text"])
    tree.tag_configure("even", background=palette["row_even"], foreground=palette["text"])
    tree.tag_configure("status_completed", foreground=palette["success"])
    tree.tag_configure("status_downloading", foreground=palette["info"])
    tree.tag_configure("status_processing", foreground=palette["info"])
    tree.tag_configure("status_paused", foreground=palette["warning"])
    tree.tag_configure("status_queued", foreground=palette["text_muted"])
    tree.tag_configure("status_failed", foreground=palette["danger"])
    tree.tag_configure("status_cancelled", foreground=palette["text_muted"])
    tree.tag_configure("status_skipped", foreground=palette["warning"])
