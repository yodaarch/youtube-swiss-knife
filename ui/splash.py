import queue
import threading
import tkinter as tk
from tkinter import ttk

class BootstrapSplash:
    def __init__(self):
        self.root=tk.Tk(); self.root.title("YouTube Swiss Knife"); self.root.geometry("450x175"); self.root.resizable(False,False); self.root.configure(bg="#0f1117")
        self.root.protocol("WM_DELETE_WINDOW",lambda:None)
        tk.Frame(self.root,bg="#e53935",height=3).pack(fill="x")
        tk.Label(self.root,text="YouTube Swiss Knife",bg="#0f1117",fg="#f0f6fc",font=("Segoe UI",14,"bold")).pack(pady=(23,8))
        self.status=tk.StringVar(value="Verifying app files…"); tk.Label(self.root,textvariable=self.status,bg="#0f1117",fg="#8b949e",font=("Segoe UI",9)).pack(pady=(0,12))
        self.style=ttk.Style(); self.style.theme_use("default"); self.style.configure("Boot.Horizontal.TProgressbar",troughcolor="#1d212d",background="#e53935",borderwidth=0)
        self.bar=ttk.Progressbar(self.root,mode="indeterminate",length=370,style="Boot.Horizontal.TProgressbar"); self.bar.pack(); self.bar.start(10)
        self.events=queue.Queue(); self.result=None; self.thread=None
    def start(self, worker):
        def run():
            try: self.events.put(("done",worker(lambda n,total:self.events.put(("progress",n,total)))))
            except Exception as e: self.events.put(("error",e))
        self.thread=threading.Thread(target=run,daemon=True); self.thread.start(); self.root.after(100,self._poll); self.root.mainloop()
        return self.result
    def _poll(self):
        try:
            while True:
                event=self.events.get_nowait()
                if event[0]=="progress":
                    _,n,total=event; mb=n/1048576; self.status.set(f"Installing ffmpeg ({mb:.1f} MB"+(f" / {total/1048576:.1f} MB)" if total else ")"))
                    if total: self.bar.stop(); self.bar.configure(mode="determinate",maximum=total,value=n)
                elif event[0]=="done": self.result=event[1]; self.root.destroy(); return
                elif event[0]=="error": self.result=event[1]; self.root.destroy(); return
        except queue.Empty: pass
        self.root.after(100,self._poll)
