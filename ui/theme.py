"""Centralized Obsidian Dark & Daylight Light theme palettes and ttk styling."""
from __future__ import annotations

import tkinter as tk
from tkinter import ttk
import customtkinter as ctk

DARK_PALETTE = {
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
}

LIGHT_PALETTE = {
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
}


def resolve_palette(theme_name: str) -> dict[str, str]:
    mode = (theme_name or "dark").lower()
    if mode == "light":
        return dict(LIGHT_PALETTE)
    if mode == "system":
        return dict(DARK_PALETTE if ctk.get_appearance_mode().lower() == "dark" else LIGHT_PALETTE)
    return dict(DARK_PALETTE)


def apply_treeview_style(root: tk.Misc, palette: dict[str, str]) -> None:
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
        rowheight=32,
        borderwidth=0,
        relief="flat",
        font=("Segoe UI", 10),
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
        padding=(8, 7),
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
