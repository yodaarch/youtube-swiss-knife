import sys
from pathlib import Path

from config import BUNDLE_ROOT, LOCALE_DIR, ROOT as APP_ROOT

sys.path.insert(0,str(BUNDLE_ROOT))
from core.bootstrap import bootstrap

def main():
    from ui.splash import BootstrapSplash
    splash=BootstrapSplash()
    report=splash.start(lambda progress:bootstrap(progress))
    if isinstance(report,Exception):
        import tkinter as tk
        from tkinter import messagebox
        root=tk.Tk(); root.withdraw(); messagebox.showerror("Startup Error",str(report)); root.destroy(); return 1
    from ui.app import MainWindow
    app=MainWindow(report,APP_ROOT,locale_dir=LOCALE_DIR); app.protocol("WM_DELETE_WINDOW",app.close); app.mainloop(); return 0

if __name__=="__main__":raise SystemExit(main())
