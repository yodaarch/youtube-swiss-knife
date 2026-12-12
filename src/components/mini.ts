import { invoke } from "@tauri-apps/api/core";
import { LogicalSize, getCurrentWindow } from "@tauri-apps/api/window";
import {
  ACTIVE_STATUSES,
  appBus,
  esc,
  setStatus,
  showToast,
  state,
  syncGlobalProgress,
} from "../state";
import type { DownloadJob } from "../types";

let miniBusy = false;
let savedSize: { width: number; height: number } | null = null;

const OVERLAY_IDS = [
  "format-backdrop",
  "ai-backdrop",
  "bm-backdrop",
  "ctx-menu",
  "palette-backdrop",
  "wizard-backdrop",
  "tx-viewer-backdrop",
  "lib-delete-backdrop",
];

function closeAllOverlays() {
  for (const id of OVERLAY_IDS) {
    document.getElementById(id)?.classList.remove("open");
  }
}

export function renderMiniShell(): string {
  return `
    <div id="mini-shell" class="mini-shell">
      <div class="mini-header">
        <div class="mini-brand">
          <span class="brand-mark" style="width:24px;height:24px;border-radius:7px;font-size:10px;flex-shrink:0">▶</span>
          <span class="mini-title" style="min-width:0">Mini Queue</span>
          <span id="mini-active-pill" class="mini-pill" style="flex-shrink:0">0 active</span>
        </div>
        <div class="dock-group" style="flex-shrink:0;max-width:100%;margin-inline-start:auto">
          <button id="mini-cancel-all-btn" class="btn btn-danger btn-xs" type="button" style="display:none">Cancel All</button>
          <button id="mini-expand-btn" class="btn btn-primary btn-xs" type="button" title="Restore full window">Full Window</button>
        </div>
      </div>
      <div id="mini-body" class="mini-body"></div>
    </div>
  `;
}

export function renderMini(): void {
  const body = document.getElementById("mini-body");
  if (!body) return;

  const all = [...state.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const activeJobs = all.filter((j) => ACTIVE_STATUSES.has(j.status));
  const finishedJobs = all.filter((j) => !ACTIVE_STATUSES.has(j.status)).slice(0, 5);

  const pill = document.getElementById("mini-active-pill");
  if (pill) {
    pill.textContent = activeJobs.length > 0 ? `${activeJobs.length} active` : "Idle";
  }
  const cancelAllBtn = document.getElementById("mini-cancel-all-btn") as HTMLButtonElement | null;
  if (cancelAllBtn) {
    cancelAllBtn.style.display = activeJobs.length > 0 ? "inline-flex" : "none";
    cancelAllBtn.textContent = `Cancel All (${activeJobs.length})`;
  }

  if (activeJobs.length === 0 && finishedJobs.length === 0) {
    body.innerHTML = `
      <div class="mini-empty">
        <div class="empty-badge" style="width:44px;height:44px;border-radius:12px;font-size:18px">⬇</div>
        <div style="font-weight:700;font-size:13.5px;color:var(--text)">No active downloads</div>
        <div style="font-size:11.5px;color:var(--text-muted);max-width:260px;line-height:1.4">
          Active transfers and your latest completed downloads appear here while Mini Mode stays on top.
        </div>
        <button id="mini-empty-expand-btn" class="btn btn-primary btn-sm" type="button">Open Full Window</button>
      </div>
    `;
    return;
  }

  const parts: string[] = [];

  if (activeJobs.length > 0) {
    parts.push(`<div class="mini-section-label">Active Transfers (${activeJobs.length})</div>`);
    for (const j of activeJobs) {
      const pct = Math.max(0, Math.min(100, j.progress || 0));
      const meta = [j.preset, j.speed || "", j.eta ? `ETA ${j.eta}` : ""].filter(Boolean).join(" · ");
      parts.push(`
        <div class="mini-job" style="min-width:0">
          <div class="mini-job-top">
            <span class="status-chip st-${esc(j.status)}" style="flex-shrink:0">${esc(j.status)}</span>
            <span class="mini-job-title" title="${esc(j.title)}">${esc(j.title)}</span>
            <button class="btn btn-danger btn-xs" style="flex-shrink:0" data-mact="cancel" data-jid="${esc(j.jobId)}" type="button">Cancel</button>
          </div>
          <div class="mini-job-prog-row">
            <div class="mini-progress" style="flex:1;min-width:0"><div class="mini-progress-fill" style="width:${pct.toFixed(1)}%"></div></div>
            <span class="mini-job-pct" style="flex-shrink:0">${Math.round(pct)}%</span>
          </div>
          <div class="mini-job-meta">${esc(meta || "Waiting…")}</div>
        </div>
      `);
    }
  }

  if (finishedJobs.length > 0) {
    parts.push(`<div class="mini-section-label">Recent Finished</div>`);
    for (const j of finishedJobs) {
      const sub = j.filepath
        ? j.filepath.split(/[\\/]/).pop() || j.preset
        : j.errorMessage || j.preset;
      parts.push(`
        <div class="mini-job" style="min-width:0">
          <div class="mini-job-top">
            <span class="status-chip st-${esc(j.status)}" style="flex-shrink:0">${esc(j.status)}</span>
            <span class="mini-job-title" title="${esc(j.title)}">${esc(j.title)}</span>
            <div class="dock-group" style="gap:4px;flex-shrink:0">
              ${j.filepath ? `<button class="btn btn-xs" data-mact="open" data-jid="${esc(j.jobId)}" type="button">Open</button>` : ""}
              ${j.status !== "completed" ? `<button class="btn btn-xs" data-mact="retry" data-jid="${esc(j.jobId)}" type="button">Retry</button>` : ""}
            </div>
          </div>
          <div class="mini-job-meta" title="${esc(j.filepath || j.errorMessage || "")}">${esc(sub)}</div>
        </div>
      `);
    }
  }

  body.innerHTML = parts.join("");
}

export async function toggleMiniMode(): Promise<void> {
  if (miniBusy) return;
  miniBusy = true;
  try {
    if (!state.miniMode) {
      closeAllOverlays();
      try {
        const win = getCurrentWindow();
        const maximized = await win.isMaximized();
        if (!maximized) {
          const phys = await win.innerSize();
          const scale = await win.scaleFactor();
          if (phys && Number.isFinite(scale) && scale > 0) {
            savedSize = {
              width: Math.round(phys.width / scale),
              height: Math.round(phys.height / scale),
            };
          }
        }
        await win.setMinSize(new LogicalSize(320, 260));
        await win.setSize(new LogicalSize(390, 480));
        await win.setAlwaysOnTop(true);
      } catch {
        // non-Tauri or OS resize constraint
      }
      state.miniMode = true;
      document.body.classList.add("mini-mode");
      renderMini();
    } else {
      state.miniMode = false;
      document.body.classList.remove("mini-mode");
      try {
        const win = getCurrentWindow();
        await win.setAlwaysOnTop(false);
        await win.setMinSize(new LogicalSize(1000, 640));
        const w = Math.max(1000, savedSize?.width ?? 1300);
        const h = Math.max(640, savedSize?.height ?? 800);
        await win.setSize(new LogicalSize(w, h));
      } catch {
        // non-Tauri or OS constraint
      }
      appBus.renderQueue();
      if (state.view === "library") appBus.renderLibrary();
      else if (state.view === "search") appBus.renderSearch();
      else if (state.view === "transcripts") appBus.renderTranscripts();
    }
  } finally {
    miniBusy = false;
  }
}

export function bindMiniEvents(): void {
  const expandBtn = document.getElementById("mini-expand-btn");
  if (expandBtn) {
    expandBtn.onclick = () => void toggleMiniMode();
  }

  const cancelAllBtn = document.getElementById("mini-cancel-all-btn");
  if (cancelAllBtn) {
    cancelAllBtn.onclick = async () => {
      try {
        const count = await invoke<number>("cancel_all_downloads");
        syncGlobalProgress();
        renderMini();
        if (count > 0) {
          showToast(`Cancelled ${count} download(s)`, "warning");
          setStatus(`Cancelled ${count} download(s)`);
        }
      } catch (err) {
        showToast(String(err), "error");
      }
    };
  }

  const body = document.getElementById("mini-body");
  if (body) {
    body.onclick = async (e) => {
      const target = e.target as HTMLElement;
      if (target.closest("#mini-empty-expand-btn")) {
        void toggleMiniMode();
        return;
      }

      const btn = target.closest<HTMLButtonElement>("[data-mact]");
      if (!btn?.dataset.mact || !btn.dataset.jid) return;
      const act = btn.dataset.mact;
      const jid = btn.dataset.jid;
      const job = state.jobs.get(jid);

      try {
        if (act === "cancel") {
          await invoke("cancel_download", { jobId: jid });
        } else if (act === "retry") {
          const nj = await invoke<DownloadJob>("retry_download", { jobId: jid });
          state.jobs.set(nj.jobId, nj);
          renderMini();
          appBus.renderQueue();
          syncGlobalProgress();
        } else if (act === "open" && job?.filepath) {
          await invoke("open_path", { path: job.filepath, reveal: false });
        }
      } catch (err) {
        showToast(String(err), "error");
      }
    };
  }
}
