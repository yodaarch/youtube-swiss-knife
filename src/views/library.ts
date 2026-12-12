import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { attachHoverScrub } from "../components/scrub";
import {
  $,
  appBus,
  esc,
  fmtBytes,
  fmtDuration,
  showToast,
  state,
  syncGlobalProgress,
  ytThumb,
} from "../state";
import type { DownloadJob, PathStat, VideoItem } from "../types";

const AUDIO_PRESETS = new Set(["MP3 320k", "M4A (AAC)", "Opus", "FLAC (Lossless)"]);
const AUDIO_EXTS = new Set([".mp3", ".m4a", ".opus", ".flac", ".wav", ".ogg"]);

let pendingDeleteJobId: string | null = null;
let lastMissingIds: string[] = [];

function getFileExt(filepath: string | null): string {
  if (!filepath) return "";
  const idx = filepath.lastIndexOf(".");
  return idx >= 0 ? filepath.slice(idx).toLowerCase() : "";
}

function classifyLibraryJob(job: DownloadJob): "video" | "audio" | "clip" {
  const ext = getFileExt(job.filepath);
  if ((job.clipStart !== null && job.clipEnd !== null) || job.preset === "Clip to GIF" || ext === ".gif") {
    return "clip";
  }
  if (AUDIO_PRESETS.has(job.preset) || AUDIO_EXTS.has(ext)) {
    return "audio";
  }
  return "video";
}

function getCompletedJobs(): DownloadJob[] {
  return [...state.jobs.values()].filter((j) => j.status === "completed");
}

function resolveKnownDuration(job: DownloadJob): number | null {
  if (!job.videoId) return null;
  const fromExplorer = state.items.find((i) => i.videoId === job.videoId)?.duration;
  if (fromExplorer !== undefined && fromExplorer !== null) return fromExplorer;
  const fromSearch = state.searchItems.find((i) => i.videoId === job.videoId)?.duration;
  if (fromSearch !== undefined && fromSearch !== null) return fromSearch;
  return null;
}

function getFilteredSortedJobs(completed: DownloadJob[]): DownloadJob[] {
  const q = state.libraryFilter.trim().toLowerCase();
  const filtered = completed.filter((job) => {
    if (state.libraryType !== "all" && classifyLibraryJob(job) !== state.libraryType) {
      return false;
    }
    if (q) {
      const hay = `${job.title}\n${job.preset}\n${job.filepath || ""}\n${job.videoId}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  filtered.sort((a, b) => {
    if (state.librarySort === "oldest") {
      return (a.completedAt || a.createdAt).localeCompare(b.completedAt || b.createdAt);
    }
    if (state.librarySort === "title") {
      return a.title.localeCompare(b.title);
    }
    if (state.librarySort === "size") {
      const sa = a.filepath ? (state.libraryStats.get(a.filepath)?.size ?? -1) : -1;
      const sb = b.filepath ? (state.libraryStats.get(b.filepath)?.size ?? -1) : -1;
      if (sb !== sa) return sb - sa;
    }
    return (b.completedAt || b.createdAt).localeCompare(a.completedAt || a.createdAt);
  });

  return filtered;
}

export function renderLibraryViewShell(): string {
  return `
    <div class="kpi-grid">
      <div class="card kpi-card">
        <div class="kpi-label">Total Downloads</div>
        <div id="kpi-lib-total" class="kpi-value">0</div>
        <div id="kpi-lib-total-sub" class="kpi-sub">Completed items</div>
      </div>
      <div class="card kpi-card">
        <div class="kpi-label">Files on Disk</div>
        <div id="kpi-lib-ondisk" class="kpi-value" style="color:var(--success)">0</div>
        <div id="kpi-lib-missing" class="kpi-sub">0 missing</div>
      </div>
      <div class="card kpi-card">
        <div class="kpi-label">Total Disk Used</div>
        <div id="kpi-lib-size" class="kpi-value" style="color:var(--info)">—</div>
        <div class="kpi-sub">Verified local files</div>
      </div>
      <div class="card kpi-card">
        <div class="kpi-label">Storage Folder</div>
        <div id="kpi-lib-dir" class="kpi-value" style="font-size:13px;font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">—</div>
        <div class="kpi-sub" style="margin-top:2px">
          <button id="lib-open-dir-btn" class="btn btn-xs" type="button">📂 Open Folder</button>
        </div>
      </div>
    </div>

    <div class="card filter-bar">
      <div class="input-wrap" style="min-width:210px;max-width:340px">
        <input id="lib-filter-input" class="input input-sm" type="text" placeholder="Filter by title, preset, path, or video ID…" />
        <button id="lib-filter-clear-btn" class="clear-input-btn" type="button" title="Clear">✕</button>
      </div>
      <div class="segmented seg-sm" id="lib-type-nav">
        <button class="seg-btn active" data-ltype="all" type="button">All</button>
        <button class="seg-btn" data-ltype="video" type="button">Videos</button>
        <button class="seg-btn" data-ltype="audio" type="button">Audio</button>
        <button class="seg-btn" data-ltype="clip" type="button">Clips</button>
      </div>
      <select id="lib-sort-select" class="select select-sm" title="Sort library">
        <option value="newest">Sort: Newest</option>
        <option value="oldest">Sort: Oldest</option>
        <option value="title">Sort: Title (A–Z)</option>
        <option value="size">Sort: Largest Size</option>
      </select>
      <div class="segmented seg-sm" id="lib-layout-nav">
        <button class="seg-btn active" data-llayout="grid" type="button" title="Card Grid">▦ Cards</button>
        <button class="seg-btn" data-llayout="list" type="button" title="Compact List">☰ List</button>
      </div>
      <div class="dock-group" style="margin-inline-start:auto">
        <button id="lib-refresh-btn" class="btn btn-sm" type="button">↻ Refresh Stats</button>
        <button id="lib-clean-missing-btn" class="btn btn-sm" type="button" disabled>Clean Missing</button>
      </div>
    </div>

    <div id="lib-scroll" class="search-results-scroll">
      <div id="lib-grid" class="video-grid"></div>
    </div>
  `;
}

export function renderLibraryDeleteModalShell(): string {
  return `
    <div id="lib-delete-backdrop" class="backdrop">
      <div class="modal" style="width:min(480px,92vw)">
        <div class="modal-header">
          <div class="modal-title">Remove Download</div>
          <button id="lib-del-close-btn" class="btn btn-sm" type="button">✕</button>
        </div>
        <div class="modal-body" style="display:flex;flex-direction:column;gap:12px">
          <div id="lib-del-title" style="font-weight:700;font-size:13.5px;overflow-wrap:anywhere"></div>
          <div id="lib-del-path" style="font-size:11.5px;color:var(--text-muted);word-break:break-all"></div>
          <div style="font-size:12.5px;color:var(--text-muted)">
            Choose whether to delete the media file from your disk as well, or only remove this entry from your Library history.
          </div>
          <div class="dock-group" style="justify-content:flex-end;margin-top:4px">
            <button id="lib-del-cancel-btn" class="btn btn-sm" type="button">Cancel</button>
            <button id="lib-del-hist-btn" class="btn btn-sm" type="button">Remove from Library only</button>
            <button id="lib-del-disk-btn" class="btn btn-danger btn-sm" type="button">🗑 Delete file from disk &amp; Library</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function closeDeleteModal() {
  pendingDeleteJobId = null;
  document.getElementById("lib-delete-backdrop")?.classList.remove("open");
}

function openDeleteModal(job: DownloadJob) {
  pendingDeleteJobId = job.jobId;
  const titleEl = document.getElementById("lib-del-title");
  const pathEl = document.getElementById("lib-del-path");
  const diskBtn = document.getElementById("lib-del-disk-btn") as HTMLButtonElement | null;
  if (titleEl) titleEl.textContent = job.title;
  if (pathEl) pathEl.textContent = job.filepath || job.outputDir || "No file path recorded";

  const stat = job.filepath ? state.libraryStats.get(job.filepath) : undefined;
  if (diskBtn) {
    const canDeleteFile = Boolean(job.filepath) && (stat ? stat.exists : true);
    diskBtn.disabled = !canDeleteFile;
    diskBtn.style.display = job.filepath ? "inline-flex" : "none";
  }
  document.getElementById("lib-delete-backdrop")?.classList.add("open");
}

export async function refreshLibraryStats(): Promise<void> {
  const completed = getCompletedJobs();
  const paths = [...new Set(completed.map((j) => j.filepath).filter((p): p is string => Boolean(p)))];
  if (paths.length === 0) {
    state.libraryStats.clear();
    renderLibrary();
    return;
  }
  try {
    const stats = await invoke<PathStat[]>("stat_paths", { paths });
    state.libraryStats.clear();
    for (const st of stats) {
      state.libraryStats.set(st.path, st);
    }
  } catch (err) {
    showToast(`Could not check disk files: ${err}`, "warning");
  }
  renderLibrary();
}

export function renderLibrary(): void {
  const grid = document.getElementById("lib-grid");
  if (!grid) return;

  const completed = getCompletedJobs();
  let onDiskCount = 0;
  let totalBytes = 0;
  const seenPaths = new Set<string>();
  const missingIds: string[] = [];

  for (const job of completed) {
    const stat = job.filepath ? state.libraryStats.get(job.filepath) : undefined;
    if (job.filepath && stat?.exists) {
      onDiskCount++;
      if (!seenPaths.has(job.filepath)) {
        seenPaths.add(job.filepath);
        totalBytes += stat.size;
      }
    } else if (!job.filepath || (stat && !stat.exists)) {
      missingIds.push(job.jobId);
    }
  }
  lastMissingIds = missingIds;

  const totalEl = document.getElementById("kpi-lib-total");
  const totalSubEl = document.getElementById("kpi-lib-total-sub");
  const onDiskEl = document.getElementById("kpi-lib-ondisk");
  const missingEl = document.getElementById("kpi-lib-missing");
  const sizeEl = document.getElementById("kpi-lib-size");
  const dirEl = document.getElementById("kpi-lib-dir");
  const cleanBtn = document.getElementById("lib-clean-missing-btn") as HTMLButtonElement | null;

  if (totalEl) totalEl.textContent = String(completed.length);
  if (totalSubEl) {
    const unchecked = completed.filter((j) => j.filepath && !state.libraryStats.has(j.filepath)).length;
    totalSubEl.textContent = unchecked > 0 ? `${unchecked} pending stat check` : "Completed items";
  }
  if (onDiskEl) onDiskEl.textContent = String(onDiskCount);
  if (missingEl) missingEl.textContent = `${missingIds.length} missing`;
  if (sizeEl) sizeEl.textContent = totalBytes > 0 ? fmtBytes(totalBytes) : "0 KB";
  if (dirEl) {
    const dir = state.settings.defaultDownloadDir || "Default Downloads";
    dirEl.textContent = dir;
    dirEl.title = dir;
  }
  if (cleanBtn) {
    cleanBtn.disabled = missingIds.length === 0;
    cleanBtn.textContent = missingIds.length > 0 ? `Clean Missing (${missingIds.length})` : "Clean Missing";
  }

  document.querySelectorAll<HTMLButtonElement>("#lib-type-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.ltype === state.libraryType);
  });
  document.querySelectorAll<HTMLButtonElement>("#lib-layout-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.llayout === state.libraryLayout);
  });
  const sortSel = document.getElementById("lib-sort-select") as HTMLSelectElement | null;
  if (sortSel) sortSel.value = state.librarySort;
  const filterInp = document.getElementById("lib-filter-input") as HTMLInputElement | null;
  if (filterInp && filterInp.value !== state.libraryFilter) {
    filterInp.value = state.libraryFilter;
  }

  grid.classList.toggle("list-mode", state.libraryLayout === "list");

  const items = getFilteredSortedJobs(completed);
  if (completed.length === 0) {
    grid.innerHTML = `<div class="lib-empty" style="grid-column:1/-1;text-align:center;padding:48px 20px;color:var(--text-muted)">
      <div style="font-size:28px;margin-bottom:8px">📚</div>
      <div style="font-weight:700;color:var(--text);margin-bottom:4px">Your Library is empty</div>
      <div>Completed downloads will appear here with disk stats, quick playback, and hover previews.</div>
    </div>`;
    return;
  }

  if (items.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:42px;color:var(--text-muted)">No downloads match your current search or type filter.</div>`;
    return;
  }

  grid.innerHTML = items
    .map((job) => {
      const kind = classifyLibraryJob(job);
      const stat = job.filepath ? state.libraryStats.get(job.filepath) : undefined;
      const exists = job.filepath ? (stat ? stat.exists : true) : false;
      const thumb = ytThumb(job.videoId, "hq");
      const dur = resolveKnownDuration(job);
      const clipLabel =
        job.clipStart !== null && job.clipEnd !== null
          ? `✂ ${fmtDuration(job.clipStart)}–${fmtDuration(job.clipEnd)}`
          : "";
      const dateStr = (job.completedAt || job.createdAt || "").slice(0, 19).replace("T", " ");
      const fileName = (job.filepath || job.outputDir || "—").split(/[\\/]/).pop() || "—";

      const sizeBadge = stat
        ? stat.exists
          ? `<span class="lib-badge lib-badge-size">${esc(fmtBytes(stat.size))}</span>`
          : `<span class="lib-badge lib-badge-missing">Missing on disk</span>`
        : !job.filepath
          ? `<span class="lib-badge lib-badge-missing">Missing on disk</span>`
          : `<span class="lib-badge lib-badge-size">Unchecked</span>`;

      const thumbInner = thumb
        ? `<img src="${esc(thumb)}" alt="" loading="lazy" />`
        : `<div class="lib-thumb-fallback">${kind === "audio" ? "🎵" : kind === "clip" ? "✂" : "🎬"}</div>`;

      const cornerBadge = clipLabel
        ? `<span class="vcard-dur">${esc(clipLabel)}</span>`
        : kind === "audio"
          ? `<span class="vcard-dur">AUDIO</span>`
          : dur !== null && dur > 0
            ? `<span class="vcard-dur">${esc(fmtDuration(dur))}</span>`
            : "";

      return `<article class="video-card lib-card ${exists ? "" : "lib-missing"}" data-jid="${esc(job.jobId)}">
        <div class="vcard-thumb" data-lact="play" data-jid="${esc(job.jobId)}" data-vid="${esc(job.videoId)}" data-base-src="${esc(thumb)}" data-dur="${dur ?? ""}">
          ${thumbInner}
          ${cornerBadge}
        </div>
        <div class="vcard-body">
          <div class="lib-badges">
            <span class="lib-badge lib-badge-preset">${esc(job.preset)}</span>
            ${sizeBadge}
            ${clipLabel ? `<span class="lib-badge lib-badge-clip">${esc(clipLabel)}</span>` : ""}
          </div>
          <div class="vcard-title" data-lact="play" data-jid="${esc(job.jobId)}" title="${esc(job.title)}">${esc(job.title)}</div>
          <div class="vcard-meta" title="${esc(job.filepath || job.outputDir)}">
            <span>${esc(dateStr)}</span>
            <span>·</span>
            <span style="min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(fileName)}</span>
          </div>
          <div class="vcard-actions">
            <button class="btn btn-primary btn-xs" data-lact="play" data-jid="${esc(job.jobId)}" type="button">▶ Play</button>
            <button class="btn btn-xs" data-lact="reveal" data-jid="${esc(job.jobId)}" type="button">📂 Folder</button>
            <button class="btn btn-xs" data-lact="delete" data-jid="${esc(job.jobId)}" type="button">🗑 Delete</button>
            ${job.url ? `<button class="btn btn-ghost btn-xs" data-lact="youtube" data-jid="${esc(job.jobId)}" type="button" title="Open on YouTube">↗ YouTube</button>` : ""}
            ${job.videoId ? `<button class="btn btn-ghost btn-xs" data-lact="index" data-jid="${esc(job.jobId)}" type="button" title="Index transcript for instant local search">📝 Index</button>` : ""}
          </div>
        </div>
      </article>`;
    })
    .join("");
}

export function bindLibraryEvents(): void {
  const filterInp = $<HTMLInputElement>("lib-filter-input");
  filterInp.oninput = () => {
    state.libraryFilter = filterInp.value;
    renderLibrary();
  };

  $("lib-filter-clear-btn").onclick = () => {
    filterInp.value = "";
    state.libraryFilter = "";
    renderLibrary();
    filterInp.focus();
  };

  $("lib-type-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-ltype]");
    if (!btn?.dataset.ltype) return;
    state.libraryType = btn.dataset.ltype as "all" | "video" | "audio" | "clip";
    renderLibrary();
  };

  $("lib-sort-select").onchange = () => {
    state.librarySort = $<HTMLSelectElement>("lib-sort-select").value as "newest" | "oldest" | "title" | "size";
    renderLibrary();
  };

  $("lib-layout-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-llayout]");
    if (!btn?.dataset.llayout) return;
    state.libraryLayout = btn.dataset.llayout as "grid" | "list";
    renderLibrary();
  };

  $("lib-open-dir-btn").onclick = async () => {
    try {
      await invoke<string>("open_download_dir");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  $("lib-refresh-btn").onclick = () => {
    void refreshLibraryStats();
  };

  $("lib-clean-missing-btn").onclick = async () => {
    if (lastMissingIds.length === 0) return;
    const targetIds = [...lastMissingIds];
    try {
      const [removed] = await invoke<[number, number]>("remove_history_jobs", {
        jobIds: targetIds,
        deleteFiles: false,
      });
      for (const id of targetIds) state.jobs.delete(id);
      renderLibrary();
      appBus.renderQueue();
      syncGlobalProgress();
      showToast(`Cleaned ${removed} missing entry(s) from Library`, "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const grid = $("lib-grid");
  attachHoverScrub(grid, ".vcard-thumb", (thumbEl) => {
    const videoId = thumbEl.dataset.vid || "";
    const baseSrc = thumbEl.dataset.baseSrc || "";
    if (!videoId || !baseSrc) return null;
    const rawDur = thumbEl.dataset.dur;
    const parsedDur = rawDur ? Number(rawDur) : NaN;
    return {
      videoId,
      duration: Number.isFinite(parsedDur) && parsedDur > 0 ? parsedDur : null,
      baseSrc,
    };
  });

  grid.onclick = async (e) => {
    const actEl = (e.target as HTMLElement).closest<HTMLElement>("[data-lact]");
    if (!actEl) return;
    const act = actEl.dataset.lact;
    const jid = actEl.dataset.jid;
    if (!jid) return;
    const job = state.jobs.get(jid);
    if (!job) return;

    if (act === "play") {
      if (!job.filepath) {
        showToast("File not found on disk — it may have been moved or deleted.", "warning");
        return;
      }
      let stat = state.libraryStats.get(job.filepath);
      if (!stat) {
        try {
          const res = await invoke<PathStat[]>("stat_paths", { paths: [job.filepath] });
          if (res[0]) {
            stat = res[0];
            state.libraryStats.set(stat.path, stat);
            renderLibrary();
          }
        } catch {
          // fall through
        }
      }
      if (stat && !stat.exists) {
        showToast("File not found on disk — it may have been moved or deleted.", "warning");
        return;
      }
      try {
        await invoke("open_path", { path: job.filepath, reveal: false });
      } catch (err) {
        showToast(String(err), "error");
      }
    } else if (act === "reveal") {
      try {
        await invoke("open_path", { path: job.filepath || job.outputDir, reveal: true });
      } catch (err) {
        showToast(String(err), "error");
      }
    } else if (act === "delete") {
      openDeleteModal(job);
    } else if (act === "youtube" && job.url) {
      void openUrl(job.url);
    } else if (act === "index" && job.videoId) {
      const item: VideoItem = {
        index: 0,
        videoId: job.videoId,
        title: job.title,
        url: job.url,
        channel: "",
        views: null,
        likes: null,
        duration: resolveKnownDuration(job),
        uploadDate: null,
        filesizeApprox: null,
        thumbnailUrl: ytThumb(job.videoId, "hq") || null,
        description: null,
        mediaType: "video",
      };
      void appBus.indexTranscripts([item]);
    }
  };

  // Delete confirmation modal handlers
  const backdrop = document.getElementById("lib-delete-backdrop");
  if (backdrop) {
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeDeleteModal();
    };
  }
  const closeBtn = document.getElementById("lib-del-close-btn");
  if (closeBtn) closeBtn.onclick = closeDeleteModal;
  const cancelBtn = document.getElementById("lib-del-cancel-btn");
  if (cancelBtn) cancelBtn.onclick = closeDeleteModal;

  const delHistBtn = document.getElementById("lib-del-hist-btn");
  if (delHistBtn) delHistBtn.onclick = async () => {
    if (!pendingDeleteJobId) return;
    const job = state.jobs.get(pendingDeleteJobId);
    if (!job) {
      closeDeleteModal();
      return;
    }
    try {
      await invoke<[number, number]>("remove_history_jobs", {
        jobIds: [job.jobId],
        deleteFiles: false,
      });
      state.jobs.delete(job.jobId);
      closeDeleteModal();
      renderLibrary();
      appBus.renderQueue();
      syncGlobalProgress();
      showToast("Removed from Library", "info");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const delDiskBtn = document.getElementById("lib-del-disk-btn");
  if (delDiskBtn) delDiskBtn.onclick = async () => {
    if (!pendingDeleteJobId) return;
    const job = state.jobs.get(pendingDeleteJobId);
    if (!job) {
      closeDeleteModal();
      return;
    }
    try {
      await invoke<[number, number]>("remove_history_jobs", {
        jobIds: [job.jobId],
        deleteFiles: true,
      });
      state.jobs.delete(job.jobId);
      closeDeleteModal();
      await refreshLibraryStats();
      appBus.renderQueue();
      syncGlobalProgress();
      showToast("Deleted file from disk and removed from Library", "success");
    } catch (err) {
      showToast(
        `Could not delete file — it may be open in another app. Try 'Remove from Library only'. (${err})`,
        "error"
      );
    }
  };
}
