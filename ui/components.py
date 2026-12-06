"""Reusable polished UI widgets: KPI cards, status pills, segmented nav, and toasts."""
from __future__ import annotations

import tkinter as tk
import customtkinter as ctk


class StatusPill(ctk.CTkFrame):
    """Compact telemetry badge with colored status dot."""

    def __init__(self, parent, text: str, dot_color: str, palette: dict[str, str]):
        super().__init__(parent, fg_color=palette["pill_bg"], corner_radius=12, height=26)
        self.pack_propagate(True)
        self._dot = ctk.CTkLabel(self, text="●", text_color=dot_color, font=("Segoe UI", 10))
        self._dot.pack(side="left", padx=(9, 4), pady=2)
        self._label = ctk.CTkLabel(self, text=text, text_color=palette["text_muted"], font=("Segoe UI", 11))
        self._label.pack(side="left", padx=(0, 9), pady=2)

    def update_state(self, text: str | None = None, dot_color: str | None = None, palette: dict[str, str] | None = None):
        if text is not None:
            self._label.configure(text=text)
        if dot_color is not None:
            self._dot.configure(text_color=dot_color)
        if palette is not None:
            self.configure(fg_color=palette["pill_bg"])
            self._label.configure(text_color=palette["text_muted"])


class KpiCard(ctk.CTkFrame):
    """Dashboard metric card with label, prominent value, and optional subtitle."""

    def __init__(self, parent, title: str, value: str, palette: dict[str, str], subtitle: str = "", accent: str | None = None):
        super().__init__(parent, fg_color=palette["surface"], border_width=1, border_color=palette["border"], corner_radius=12)
        self._title = ctk.CTkLabel(self, text=title.upper(), text_color=palette["text_muted"], font=("Segoe UI", 10, "bold"), anchor="w")
        self._title.pack(fill="x", padx=14, pady=(12, 2))
        self._value = ctk.CTkLabel(self, text=value, text_color=accent or palette["text"], font=("Segoe UI", 22, "bold"), anchor="w")
        self._value.pack(fill="x", padx=14, pady=(0, 2))
        self._sub = ctk.CTkLabel(self, text=subtitle, text_color=palette["text_muted"], font=("Segoe UI", 11), anchor="w")
        self._sub.pack(fill="x", padx=14, pady=(0, 10))
        self._custom_accent = accent

    def set_values(self, value: str, subtitle: str | None = None, title: str | None = None):
        self._value.configure(text=value)
        if subtitle is not None:
            self._sub.configure(text=subtitle)
        if title is not None:
            self._title.configure(text=title.upper())

    def apply_palette(self, palette: dict[str, str]):
        self.configure(fg_color=palette["surface"], border_color=palette["border"])
        self._title.configure(text_color=palette["text_muted"])
        self._value.configure(text_color=self._custom_accent or palette["text"])
        self._sub.configure(text_color=palette["text_muted"])


class SegmentedNav(ctk.CTkFrame):
    """Crisp segmented navigation bar supporting live labels/badges."""

    def __init__(self, parent, items: list[tuple[str, str]], palette: dict[str, str], on_change):
        super().__init__(parent, fg_color=palette["surface_alt"], corner_radius=10, border_width=1, border_color=palette["border"])
        self._palette = palette
        self._on_change = on_change
        self._buttons: dict[str, ctk.CTkButton] = {}
        self._current = items[0][0] if items else ""
        for key, label in items:
            btn = ctk.CTkButton(
                self,
                text=label,
                height=30,
                corner_radius=8,
                font=("Segoe UI", 12, "bold"),
                command=lambda k=key: self.select(k),
            )
            btn.pack(side="left", padx=3, pady=3)
            self._buttons[key] = btn
        self._refresh_styles()

    @property
    def current(self) -> str:
        return self._current

    def select(self, key: str, notify: bool = True):
        if key not in self._buttons:
            return
        self._current = key
        self._refresh_styles()
        if notify and self._on_change:
            self._on_change(key)

    def set_label(self, key: str, text: str):
        if key in self._buttons:
            self._buttons[key].configure(text=text)

    def apply_palette(self, palette: dict[str, str]):
        self._palette = palette
        self.configure(fg_color=palette["surface_alt"], border_color=palette["border"])
        self._refresh_styles()

    def _refresh_styles(self):
        p = self._palette
        for key, btn in self._buttons.items():
            if key == self._current:
                btn.configure(fg_color=p["accent"], hover_color=p["accent_hover"], text_color="#ffffff")
            else:
                btn.configure(fg_color="transparent", hover_color=p["surface_hover"], text_color=p["text_muted"])


class ToastManager:
    """Non-blocking bottom-right toast notification overlay."""

    def __init__(self, root: tk.Misc, palette: dict[str, str]):
        self._root = root
        self._palette = palette
        self._frame: ctk.CTkFrame | None = None
        self._after_id: str | None = None

    def apply_palette(self, palette: dict[str, str]):
        self._palette = palette

    def show(self, message: str, level: str = "info", duration_ms: int = 3400):
        self.dismiss()
        p = self._palette
        accent = {
            "success": p["success"],
            "warning": p["warning"],
            "error": p["danger"],
            "info": p["info"],
        }.get(level, p["info"])

        frame = ctk.CTkFrame(
            self._root,
            fg_color=p["toast_bg"],
            border_width=1,
            border_color=p["border"],
            corner_radius=10,
        )
        strip = ctk.CTkFrame(frame, fg_color=accent, width=4, corner_radius=2)
        strip.pack(side="left", fill="y", padx=(8, 8), pady=8)
        label = ctk.CTkLabel(
            frame,
            text=message,
            text_color=p["text"],
            font=("Segoe UI", 12),
            wraplength=360,
            justify="left",
        )
        label.pack(side="left", padx=(0, 10), pady=10)
        close_btn = ctk.CTkButton(
            frame,
            text="✕",
            width=26,
            height=26,
            corner_radius=6,
            fg_color="transparent",
            hover_color=p["surface_hover"],
            text_color=p["text_muted"],
            command=self.dismiss,
        )
        close_btn.pack(side="right", padx=(0, 8), pady=6)
        frame.place(relx=1.0, rely=1.0, x=-18, y=-44, anchor="se")
        frame.lift()
        self._frame = frame
        self._after_id = self._root.after(duration_ms, self.dismiss)

    def dismiss(self):
        if self._after_id:
            try:
                self._root.after_cancel(self._after_id)
            except Exception:
                pass
            self._after_id = None
        if self._frame is not None:
            try:
                self._frame.destroy()
            except Exception:
                pass
            self._frame = None
