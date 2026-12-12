import { invoke } from "@tauri-apps/api/core";
import { $, ACTIVE_STATUSES, appBus, esc, setStatus, showToast, state, syncGlobalProgress } from "../state";
import type { DownloadJob } from "../types";

export function renderQueueViewShell(): string {
  return `
    <div class="kpi-grid">
      <div class="card kpi-card"><div class="kpi-label">Downloading</div><div id="kpi-q-active" class="kpi-value" style="color:var(--info)">0</div><div class="kpi-sub">Active transfers</div></div>
      <div class="card kpi-card"><div class="kpi-label">Queued</div><div id="kpi-q-queued" class="kpi-value" style="color:var(--warning)">0</div><div class="kpi-sub">Waiting for worker</div></div>
      <div class="card kpi-card"><div class="kpi-label">Completed</div><div id="kpi-q-done" class="kpi-value" style="color:var(--success)">0</div><div class="kpi-sub">Saved to disk</div></div>
      <div class="card kpi-card"><div class="kpi-label">Failed / Skipped</div><div id="kpi-q-failed" class="kpi-value" style="color:var(--danger)">0</div><div class="kpi-sub">Retry or archived</div></div>
    </div>

    <div class="card filter-bar">
      <div class="segmented seg-sm" id="queue-sub-nav">
        <button class="seg-btn active" data-qtab="active">Active Queue</button>
        <button class="seg-btn" data-qtab="history">History</button>
      </div>
      <div class="dock-group" style="margin-inline-start:auto">
        <button id="queue-mini-btn" class="btn btn-sm" type="button" title="Switch to compact always-on-top Mini Mode">🗗 Mini Mode</button>
        <button id="cancel-all-btn" class="btn btn-danger btn-sm" disabled type="button">Cancel All</button>
        <button id="clear-history-btn" class="btn btn-sm" type="button">Clear History</button>
      </div>
    </div>

    <div class="card table-card">
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:118px">Status</th>
              <th>Title</th>
              <th style="width:104px">Preset</th>
              <th style="width:145px">Progress / File</th>
              <th style="width:110px">Speed / ETA</th>
              <th style="width:142px;text-align:end">Actions</th>
            </tr>
          </thead>
          <tbody id="queue-tbody"></tbody>
        </table>
      </div>
    </div>
  `;
}

export function renderQueue() {
  document.querySelectorAll<HTMLButtonElement>("#queue-sub-nav .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.qtab === state.queueTab)
  );
  const all = [...state.jobs.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  let nAct = 0;
  let nQ = 0;
  let nDone = 0;
  let nFail = 0;
  const activeJobs: DownloadJob[] = [];
  const histJobs: DownloadJob[] = [];

  for (const j of all) {
    if (ACTIVE_STATUSES.has(j.status)) {
      if (j.status === "queued") nQ++;
      else nAct++;
      activeJobs.push(j);
    } else {
      if (j.status === "completed") nDone++;
      else nFail++;
      histJobs.push(j);
    }
  }

  $("kpi-q-active").textContent = String(nAct);
  $("kpi-q-queued").textContent = String(nQ);
  $("kpi-q-done").textContent = String(nDone);
  $("kpi-q-failed").textContent = String(nFail);

  const badge = $("queue-badge");
  const totalActive = nAct + nQ;
  badge.style.display = totalActive > 0 ? "inline" : "none";
  badge.textContent = String(totalActive);

  const cancelAllBtn = $<HTMLButtonElement>("cancel-all-btn");
  cancelAllBtn.disabled = totalActive === 0;
  cancelAllBtn.textContent = totalActive > 0 ? `Cancel All (${totalActive})` : "Cancel All";

  const list = state.queueTab === "active" ? activeJobs : histJobs;
  const tbody = $("queue-tbody");
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:34px;color:var(--text-muted)">No ${state.queueTab === "active" ? "active downloads" : "download history"} yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map((j) => {
      const progCell = ACTIVE_STATUSES.has(j.status)
        ? `<div style="display:flex;align-items:center;gap:8px"><div class="mini-progress"><div class="mini-progress-fill" style="width:${j.progress.toFixed(1)}%"></div></div><span style="font-size:11px;width:36px;flex-shrink:0;text-align:end">${Math.round(j.progress)}%</span></div>`
        : `<span title="${esc(j.filepath || j.errorMessage || "")}" style="color:var(--text-muted)">${esc((j.filepath || j.errorMessage || "—").split(/[\\/]/).pop() || "")}</span>`;

      const speedEta = ACTIVE_STATUSES.has(j.status)
        ? `${esc(j.speed || "—")} ${j.eta ? `· ${esc(j.eta)}` : ""}`
        : esc((j.completedAt || "").slice(0, 19).replace("T", " "));

      const actions = ACTIVE_STATUSES.has(j.status)
        ? `<button class="btn btn-sm btn-danger" data-qact="cancel" data-jid="${esc(j.jobId)}">Cancel</button>`
        : `
          ${j.filepath ? `<button class="btn btn-sm" data-qact="open" data-jid="${esc(j.jobId)}">Open</button><button class="btn btn-sm" data-qact="reveal" data-jid="${esc(j.jobId)}">Folder</button>` : ""}
          ${j.status !== "completed" ? `<button class="btn btn-sm" data-qact="retry" data-jid="${esc(j.jobId)}">Retry</button>` : ""}
        `;

      return `<tr>
        <td><span class="status-chip st-${esc(j.status)}">${esc(j.status)}</span></td>
        <td title="${esc(j.title)}">${esc(j.title)}</td>
        <td style="color:var(--text-muted)">${esc(j.preset)}</td>
        <td>${progCell}</td>
        <td style="color:var(--text-muted);font-variant-numeric:tabular-nums">${speedEta}</td>
        <td style="text-align:end"><div class="dock-group" style="justify-content:flex-end;gap:4px">${actions}</div></td>
      </tr>`;
    })
    .join("");
}

export function bindQueueEvents() {
  $("queue-sub-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-qtab]");
    if (!btn?.dataset.qtab) return;
    state.queueTab = btn.dataset.qtab as "active" | "history";
    document.querySelectorAll<HTMLButtonElement>("#queue-sub-nav .seg-btn").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderQueue();
  };
  $("queue-mini-btn").onclick = () => {
    void appBus.toggleMiniMode();
  };
  $("cancel-all-btn").onclick = async () => {
    const count = await invoke<number>("cancel_all_downloads");
    renderQueue();
    syncGlobalProgress();
    if (state.miniMode) appBus.renderMini();
    if (count > 0) {
      showToast(`Cancelled ${count} download(s)`, "warning");
      setStatus(`Cancelled ${count} download(s)`);
    }
  };
  $("clear-history-btn").onclick = async () => {
    await invoke("clear_history");
    for (const [id, j] of [...state.jobs.entries()]) {
      if (!ACTIVE_STATUSES.has(j.status)) state.jobs.delete(id);
    }
    renderQueue();
    syncGlobalProgress();
    appBus.renderLibrary();
    if (state.miniMode) appBus.renderMini();
    showToast("Download history cleared", "info");
  };
  $("queue-tbody").onclick = async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-qact]");
    if (!btn) return;
    const jid = btn.dataset.jid!;
    const job = state.jobs.get(jid);
    if (btn.dataset.qact === "cancel") {
      await invoke("cancel_download", { jobId: jid });
      syncGlobalProgress();
      if (state.miniMode) appBus.renderMini();
    } else if (btn.dataset.qact === "retry") {
      const nj = await invoke<DownloadJob>("retry_download", { jobId: jid });
      state.jobs.set(nj.jobId, nj);
      renderQueue();
      syncGlobalProgress();
      appBus.renderLibrary();
      if (state.miniMode) appBus.renderMini();
    } else if (btn.dataset.qact === "open" && job?.filepath)
      await invoke("open_path", { path: job.filepath, reveal: false });
    else if (btn.dataset.qact === "reveal" && job)
      await invoke("open_path", { path: job.filepath || job.outputDir, reveal: true });
  };
}
