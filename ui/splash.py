import queue
import threading
import tkinter as tk
from tkinter import ttk


class BootstrapSplash:
    def __init__(self):
        self.root = tk.Tk()
        self.root.title("YouTube Swiss Knife")
        width, height = 460, 185
        sx = self.root.winfo_screenwidth()
        sy = self.root.winfo_screenheight()
        self.root.geometry(f"{width}x{height}+{(sx - width) // 2}+{(sy - height) // 2}")
        self.root.resizable(False, False)
        self.root.configure(bg="#0b0d12")
        self.root.protocol("WM_DELETE_WINDOW", lambda: None)

        tk.Frame(self.root, bg="#e53935", height=3).pack(fill="x")
        card = tk.Frame(self.root, bg="#0b0d12")
        card.pack(fill="both", expand=True, padx=28, pady=22)

        header = tk.Frame(card, bg="#0b0d12")
        header.pack(fill="x", pady=(4, 10))
        tk.Label(header, text="▶", bg="#e53935", fg="#ffffff", font=("Segoe UI", 11, "bold"), padx=7, pady=2).pack(side="left", padx=(0, 10))
        tk.Label(header, text="YouTube Swiss Knife", bg="#0b0d12", fg="#f0f6fc", font=("Segoe UI", 15, "bold")).pack(side="left")

        self.status = tk.StringVar(value="Verifying engine and media tools…")
        tk.Label(card, textvariable=self.status, bg="#0b0d12", fg="#8b949e", font=("Segoe UI", 10), anchor="w").pack(fill="x", pady=(2, 14))

        self.style = ttk.Style()
        try:
            self.style.theme_use("clam")
        except tk.TclError:
            self.style.theme_use("default")
        self.style.configure(
            "Boot.Horizontal.TProgressbar",
            troughcolor="#1b202d",
            background="#e53935",
            bordercolor="#1b202d",
            lightcolor="#e53935",
            darkcolor="#e53935",
            thickness=7,
        )
        self.bar = ttk.Progressbar(card, mode="indeterminate", style="Boot.Horizontal.TProgressbar")
        self.bar.pack(fill="x")
        self.bar.start(10)

        self.events = queue.Queue()
        self.result = None
        self.thread = None

    def start(self, worker):
        def run():
            try:
                self.events.put(("done", worker(lambda n, total: self.events.put(("progress", n, total)))))
            except Exception as e:
                self.events.put(("error", e))

        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()
        self.root.after(100, self._poll)
        self.root.mainloop()
        return self.result

    def _poll(self):
        try:
            while True:
                event = self.events.get_nowait()
                if event[0] == "progress":
                    _, n, total = event
                    mb = n / 1048576
                    self.status.set(f"Installing ffmpeg ({mb:.1f} MB" + (f" / {total / 1048576:.1f} MB)" if total else ")"))
                    if total:
                        self.bar.stop()
                        self.bar.configure(mode="determinate", maximum=total, value=n)
                elif event[0] in ("done", "error"):
                    self.result = event[1]
                    self.root.destroy()
                    return
        except queue.Empty:
            pass
        self.root.after(100, self._poll)
