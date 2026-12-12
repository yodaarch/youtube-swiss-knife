import { invoke } from "@tauri-apps/api/core";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { attachHoverScrub } from "../components/scrub";
import { createTranslator } from "../i18n";
import { DOWNLOAD_PRESETS } from "../themes";
import {
  $,
  appBus,
  ensureSettingsSynced,
  esc,
  fmtBytes,
  fmtDuration,
  parseTimestamp,
  setStatus,
  showToast,
  state,
  syncGlobalProgress,
} from "../state";
import type { DurationFilter } from "../state";
import type { DownloadJob, FetchResponse, VideoItem } from "../types";
import { openLoadedInSearch, syncSearchSourceCounts } from "./search";

export function renderExplorerViewShell(t: (k: string) => string): string {
  return `
    <!-- Clean Explorer URL / Channel Fetch Bar -->
    <div class="card explorer-omnibox">
      <div class="input-wrap" style="min-width:220px">
        <input id="url-input" class="input" type="text" placeholder="${esc(t("urlPlaceholder"))}" />
        <button id="clear-url-btn" class="clear-input-btn" title="Clear" type="button">✕</button>
      </div>
      <button id="fetch-btn" class="btn btn-primary btn-lg" data-i18n="fetch" type="button">${t("fetch")}</button>
      <button id="stop-btn" class="btn btn-danger btn-lg" disabled data-i18n="stop" type="button">${t("stop")}</button>
      <button id="save-bm-btn" class="btn" title="Save bookmark" type="button">★ <span data-i18n="saveBookmark">${t("saveBookmark")}</span></button>
      <button id="exp-to-search-btn" class="btn" title="Open loaded videos in Visual Search Engine" type="button">🔍 Search Loaded</button>
      <div id="pro-toggle" class="switch-wrap" title="Toggle Pro Controls">
        <div id="pro-track" class="switch-track"><div class="switch-thumb"></div></div>
        <span data-i18n="pro">${t("pro")}</span>
      </div>
    </div>

    <div class="card filter-bar">
      <input id="filter-input" class="input input-sm" style="width:230px;max-width:100%" placeholder="${esc(t("filterPlaceholder"))}" />
      <div class="segmented seg-sm" id="dur-nav">
        <button class="seg-btn active" data-dur="all">All</button>
        <button class="seg-btn" data-dur="short">&lt; 5m</button>
        <button class="seg-btn" data-dur="medium">5–20m</button>
        <button class="seg-btn" data-dur="long">&gt; 20m</button>
      </div>
      <select id="content-tab" class="select select-sm">
        <option value="All">All</option>
        <option value="Videos">Videos</option>
        <option value="Shorts">Shorts</option>
        <option value="Live">Live</option>
      </select>
      <button id="select-all-btn" class="btn btn-sm" data-i18n="selectAll" type="button">${t("selectAll")}</button>
      <button id="clear-sel-btn" class="btn btn-sm" data-i18n="clear" type="button">${t("clear")}</button>
      <span id="selection-pill" class="selection-pill">0 selected</span>
    </div>

    <div class="explorer-split">
      <div class="card table-card">
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th class="col-check">✓</th>
                <th data-sort="title" id="th-title">${t("colTitle")}</th>
                <th class="col-channel" data-sort="channel" id="th-channel">${t("colChannel")}</th>
                <th class="col-views" data-sort="views" id="th-views">${t("colViews")}</th>
                <th class="col-dur" data-sort="duration" id="th-duration">${t("colDuration")}</th>
              </tr>
            </thead>
            <tbody id="video-tbody"></tbody>
          </table>
        </div>
        <div id="empty-state" class="empty-state">
          <div class="empty-badge">▶</div>
          <div style="font-size:17px;font-weight:700" data-i18n="emptyTitle">${t("emptyTitle")}</div>
          <div style="color:var(--text-muted);max-width:440px;line-height:1.5" data-i18n="emptySub">${t("emptySub")}</div>
          <div class="dock-group" style="margin-top:4px">
            <button id="empty-import-btn" class="btn" data-i18n="importUrls" type="button">${t("importUrls")}</button>
            <button id="empty-go-search-btn" class="btn btn-primary" type="button">🔍 Open Search Engine</button>
          </div>
        </div>
      </div>

      <aside class="card inspector-card">
        <div id="insp-thumb" class="thumb-wrap">Select a video</div>
        <div id="insp-title" class="insp-title">No video selected</div>
        <div id="insp-meta" class="insp-meta">
          <span>Channel</span><strong>—</strong>
          <span>Views</span><strong>—</strong>
          <span>Duration</span><strong>—</strong>
          <span>Type</span><strong>—</strong>
        </div>
        <div style="margin-top:auto;display:flex;flex-direction:column;gap:7px">
          <button id="insp-ai-btn" class="btn btn-primary" style="width:100%" type="button">✨ <span data-i18n="aiSummary">${t("aiSummary")}</span></button>
          <button id="insp-formats-btn" class="btn" style="width:100%" type="button">🎛 <span data-i18n="formats">${t("formats")}</span></button>
          <div class="insp-grid">
            <button id="insp-thumb-btn" class="btn btn-sm" data-i18n="hdThumb" type="button">${t("hdThumb")}</button>
            <button id="insp-comments-btn" class="btn btn-sm" data-i18n="comments" type="button">${t("comments")}</button>
            <button id="insp-txt-btn" class="btn btn-sm" data-i18n="textTxt" type="button">${t("textTxt")}</button>
            <button id="insp-srt-btn" class="btn btn-sm" data-i18n="srtSub" type="button">${t("srtSub")}</button>
          </div>
          <button id="insp-index-tx-btn" class="btn btn-sm" style="width:100%" type="button" title="Index transcript for instant 0-token phrase search">💬 Index Transcript</button>
          <button id="insp-open-btn" class="btn btn-ghost btn-sm" style="width:100%" type="button"><span data-i18n="openBrowser">${t("openBrowser")}</span> ↗</button>
        </div>
      </aside>
    </div>

    <div class="card dock">
      <div class="dock-row">
        <div class="dock-group">
          <button id="dl-sel-btn" class="btn btn-primary btn-lg" data-i18n="downloadSelected" type="button">${t("downloadSelected")}</button>
          <button id="dl-all-btn" class="btn btn-lg" data-i18n="downloadAll" type="button">${t("downloadAll")}</button>
          <select id="preset-select" class="select">
            ${DOWNLOAD_PRESETS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("")}
          </select>
        </div>
        <div class="dock-group">
          <button id="import-btn" class="btn" data-i18n="importUrls" type="button">${t("importUrls")}</button>
          <button id="export-btn" class="btn" data-i18n="exportList" type="button">${t("exportList")}</button>
          <button id="index-tx-btn" class="btn" type="button" title="Index transcripts for instant 0-token phrase search">💬 Index Transcripts</button>
          <button id="batch-txt-btn" class="btn" data-i18n="batchTxt" type="button">${t("batchTxt")}</button>
          <button id="batch-srt-btn" class="btn" data-i18n="batchSrt" type="button">${t("batchSrt")}</button>
        </div>
      </div>

      <div id="pro-bar" class="pro-bar hidden">
        <span class="pro-tag">PRO</span>
        <input id="limit-input" class="input input-sm" style="width:115px" placeholder="Limit (e.g. 50)" />
        <label class="check-row"><input id="deep-scan-cb" type="checkbox" /> Deep scan (views &amp; sizes)</label>
        <input id="clip-start-input" class="input input-sm" style="width:130px" placeholder="Clip start (0:15)" />
        <input id="clip-end-input" class="input input-sm" style="width:130px" placeholder="Clip end (0:45)" />
      </div>
    </div>
  `;
}

export function updateColumnHeadings() {
  const t = createTranslator(state.settings.language);
  const cols: Array<[typeof state.sortCol, string, string]> = [
    ["title", "th-title", t("colTitle")],
    ["channel", "th-channel", t("colChannel")],
    ["views", "th-views", t("colViews")],
    ["duration", "th-duration", t("colDuration")],
  ];
  for (const [col, id, label] of cols) {
    const arrow = state.sortCol === col ? (state.sortDesc ? " ▼" : " ▲") : "";
    $(id).textContent = label + arrow;
  }
}

function matchesDuration(item: VideoItem): boolean {
  if (state.durationFilter === "all") return true;
  if (item.duration === null) return false;
  if (state.durationFilter === "short") return item.duration < 300;
  if (state.durationFilter === "medium") return item.duration >= 300 && item.duration <= 1200;
  return item.duration > 1200;
}

function matchesTextFilter(item: VideoItem, rawFilter: string): boolean {
  const trimmed = rawFilter.trim().toLowerCase();
  if (!trimmed) return true;
  const hay = `${item.title} ${item.channel} ${item.description ?? ""}`.toLowerCase();
  for (const tok of trimmed.split(/\s+/)) {
    if (tok.startsWith("-") && tok.length > 1) {
      if (hay.includes(tok.slice(1))) return false;
    } else if (!hay.includes(tok)) {
      return false;
    }
  }
  return true;
}

export function getFocusedItem(): VideoItem | null {
  if (!state.focusedId) return null;
  return state.items.find((i) => i.videoId === state.focusedId) ?? null;
}

export function updateSelectionPill() {
  const sel = state.items.filter((i) => i.selected);
  const bytes = sel.reduce((acc, i) => acc + (i.filesizeApprox || 0), 0);
  const est = bytes > 0 ? ` · ~${fmtBytes(bytes)}` : "";
  $("selection-pill").textContent = `${sel.length} selected${est}`;
}

export function renderExplorer() {
  state.visible = state.items.filter(
    (it) => matchesTextFilter(it, state.filterText) && matchesDuration(it)
  );
  $("empty-state").classList.toggle("hidden", state.items.length > 0);
  syncSearchSourceCounts();

  const tbody = $("video-tbody");
  tbody.innerHTML = state.visible
    .map((item) => {
      const focused = state.focusedId === item.videoId ? "focused" : "";
      const views = item.views !== null ? item.views.toLocaleString() : "—";
      return `<tr class="${focused}" data-vid="${esc(item.videoId)}" data-idx="${item.index}">
        <td class="col-check"><input class="row-checkbox" type="checkbox" ${item.selected ? "checked" : ""} /></td>
        <td title="${esc(item.title)}">${esc(item.title)}</td>
        <td class="col-channel" title="${esc(item.channel)}">${esc(item.channel)}</td>
        <td class="col-views">${views}</td>
        <td class="col-dur">${fmtDuration(item.duration)}</td>
      </tr>`;
    })
    .join("");
  updateSelectionPill();
}

export function renderInspector() {
  const item = getFocusedItem();
  const thumb = $("insp-thumb");
  delete thumb.dataset.scrubFrame;
  delete thumb.dataset.scrubFailed;
  delete thumb.dataset.scrubBase;
  if (!item) {
    thumb.innerHTML = "Select a video";
    $("insp-title").textContent = "No video selected";
    $("insp-meta").innerHTML = `<span>Channel</span><strong>—</strong><span>Views</span><strong>—</strong><span>Duration</span><strong>—</strong><span>Type</span><strong>—</strong>`;
    return;
  }
  const src =
    item.thumbnailUrl ||
    (item.videoId.length === 11 ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : "");
  thumb.innerHTML = src ? `<img src="${esc(src)}" alt="" loading="lazy" />` : "No preview";
  $("insp-title").textContent = item.title;
  const views = item.views !== null ? item.views.toLocaleString() : "—";
  $("insp-meta").innerHTML = `
    <span>Channel</span><strong title="${esc(item.channel)}">${esc(item.channel || "—")}</strong>
    <span>Views</span><strong>${views}</strong>
    <span>Duration</span><strong>${fmtDuration(item.duration)}</strong>
    <span>Type</span><strong>${esc(item.mediaType)}</strong>
  `;
}

export async function doFetch() {
  const url = $<HTMLInputElement>("url-input").value.trim();
  if (!url) return;
  await ensureSettingsSynced();
  let limit: number | null = null;
  if (state.settings.proMode) {
    const rawLim = $<HTMLInputElement>("limit-input").value.trim();
    if (rawLim) {
      const n = Number(rawLim);
      if (!Number.isInteger(n) || n <= 0) {
        showToast("Limit must be a positive whole number.", "error");
        return;
      }
      limit = n;
    }
  }
  const deep = state.settings.proMode && $<HTMLInputElement>("deep-scan-cb").checked;
  state.fetching = true;
  $<HTMLButtonElement>("stop-btn").disabled = false;
  appBus.switchView("explorer");
  setStatus("Fetching…");
  syncGlobalProgress();

  try {
    const resp = await invoke<FetchResponse>("fetch_videos", {
      url,
      limit,
      deep,
      contentTab: state.contentTab,
    });
    state.channel = resp.channel;
    state.items = resp.items.map((i) => ({ ...i, selected: false }));
    state.focusedId = state.items[0]?.videoId ?? null;
    state.sortCol = null;
    updateColumnHeadings();
    renderExplorer();
    renderInspector();
    const msg =
      `Loaded ${state.items.length} video(s)` +
      (resp.warnings.length ? ` (${resp.warnings.length} warning(s))` : "");
    setStatus(msg);
    showToast(msg, state.items.length ? "success" : "warning");
  } catch (err) {
    setStatus(String(err));
    showToast(String(err), "error");
  } finally {
    state.fetching = false;
    $<HTMLButtonElement>("stop-btn").disabled = true;
    syncGlobalProgress();
  }
}

export async function doDownload(
  items: VideoItem[],
  formatId: string | null = null,
  presetOverride?: string
) {
  if (items.length === 0) {
    showToast("Select one or more videos first.", "info");
    return;
  }
  await ensureSettingsSynced();
  const activePreset = presetOverride || state.preset;
  let clipStart: number | null = null;
  let clipEnd: number | null = null;
  if (state.settings.proMode && state.view === "explorer") {
    const sTxt = $<HTMLInputElement>("clip-start-input").value.trim();
    const eTxt = $<HTMLInputElement>("clip-end-input").value.trim();
    if (sTxt || eTxt) {
      clipStart = parseTimestamp(sTxt);
      clipEnd = parseTimestamp(eTxt);
      if (clipStart === null || clipEnd === null || clipEnd <= clipStart) {
        showToast("Enter valid clip start & end times (end > start).", "error");
        return;
      }
    }
  }
  if (activePreset === "Clip to GIF" && (clipStart === null || clipEnd === null)) {
    showToast("Enable Pro mode in Explorer and enter clip start & end times for GIFs.", "warning");
    return;
  }
  try {
    const created = await invoke<DownloadJob[]>("enqueue_downloads", {
      items,
      preset: formatId ? `Custom (${formatId})` : activePreset,
      formatId,
      clipStart,
      clipEnd,
    });
    for (const j of created) state.jobs.set(j.jobId, j);
    state.queueTab = "active";
    document.querySelectorAll<HTMLButtonElement>("#queue-sub-nav .seg-btn").forEach((b) =>
      b.classList.toggle("active", b.dataset.qtab === "active")
    );
    appBus.renderQueue();
    syncGlobalProgress();
    showToast(`Queued ${created.length} download(s)`, "info");
    appBus.switchView("queue");
  } catch (err) {
    showToast(String(err), "error");
  }
}

export async function saveTranscriptAction(item: VideoItem | null, fmt: "txt" | "srt") {
  if (!item) return showToast("Select a video first.", "info");
  await ensureSettingsSynced();
  const dest = await saveDialog({
    defaultPath: `${item.videoId || "transcript"}.${fmt}`,
    filters: [{ name: fmt.toUpperCase(), extensions: [fmt] }],
  });
  if (!dest) return;
  state.busyCount++;
  setStatus(`Extracting ${fmt.toUpperCase()}…`);
  syncGlobalProgress();
  try {
    await invoke("save_transcript", { url: item.url, destination: dest, fmt });
    showToast(`Saved ${fmt.toUpperCase()} transcript`, "success");
    setStatus(`Transcript saved: ${dest}`);
  } catch (err) {
    showToast(String(err), "error");
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

export async function saveBatchSubs(items: VideoItem[], fmt: "txt" | "srt") {
  if (!items.length) return showToast("Select one or more videos first.", "info");
  await ensureSettingsSynced();
  const folder = await openDialog({
    directory: true,
    defaultPath: state.settings.defaultDownloadDir || undefined,
  });
  if (typeof folder !== "string") return;
  state.busyCount++;
  setStatus(`Exporting ${items.length} ${fmt.toUpperCase()} files…`);
  syncGlobalProgress();
  try {
    const [ok, fail] = await invoke<[number, number]>("batch_transcripts", {
      items,
      folder,
      fmt,
    });
    showToast(
      `Saved ${ok} transcript(s)` + (fail ? ` · ${fail} failed` : ""),
      fail ? "warning" : "success"
    );
    setStatus(`Saved ${ok} transcript(s)`);
  } catch (err) {
    showToast(String(err), "error");
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

async function saveThumbnailAction(item: VideoItem | null) {
  if (!item) return showToast("Select a video first.", "info");
  const dest = await saveDialog({
    defaultPath: `${item.videoId || "thumbnail"}.jpg`,
    filters: [{ name: "JPEG Image", extensions: ["jpg", "jpeg", "png", "webp"] }],
  });
  if (!dest) return;
  state.busyCount++;
  syncGlobalProgress();
  try {
    await invoke("save_thumbnail", {
      videoId: item.videoId,
      fallbackUrl: item.thumbnailUrl,
      destination: dest,
    });
    showToast("HD thumbnail saved", "success");
  } catch (err) {
    showToast(String(err), "error");
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

async function exportCommentsAction(item: VideoItem | null) {
  if (!item) return showToast("Select a video first.", "info");
  await ensureSettingsSynced();
  const dest = await saveDialog({
    defaultPath: `${item.videoId || "comments"}_comments.csv`,
    filters: [
      { name: "CSV", extensions: ["csv"] },
      { name: "JSON", extensions: ["json"] },
    ],
  });
  if (!dest) return;
  state.busyCount++;
  setStatus("Exporting up to 1,000 comments…");
  syncGlobalProgress();
  try {
    const count = await invoke<number>("export_comments", {
      url: item.url,
      destination: dest,
      maxComments: 1000,
    });
    showToast(`Exported ${count} comments`, "success");
    setStatus(`Exported ${count} comments`);
  } catch (err) {
    showToast(String(err), "error");
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

export async function exportItemsAction(items: VideoItem[], label = "video(s)") {
  if (!items.length) return showToast("Load videos before exporting.", "info");
  await ensureSettingsSynced();
  const rawExt = (state.settings.defaultExportFormat || "csv").toLowerCase();
  const ext = ["csv", "json", "txt", "md"].includes(rawExt) ? rawExt : "csv";
  const allFilters = [
    { id: "csv", name: "CSV (*.csv)", extensions: ["csv"] },
    { id: "json", name: "JSON (*.json)", extensions: ["json"] },
    { id: "txt", name: "Text (*.txt)", extensions: ["txt"] },
    { id: "md", name: "Markdown (*.md)", extensions: ["md"] },
  ];
  // Put the user's configured default export format FIRST so Windows Save Dialog defaults to that extension!
  const filters = [
    ...allFilters.filter((f) => f.id === ext),
    ...allFilters.filter((f) => f.id !== ext),
  ].map(({ name, extensions }) => ({ name, extensions }));

  const dest = await saveDialog({
    defaultPath: `youtube_export.${ext}`,
    filters,
  });
  if (!dest) return;
  try {
    const includeTitles = Boolean(state.settings.includeTitlesOnExport);
    await invoke("export_items", {
      items,
      destination: dest,
      includeTitles,
    });
    const fileName = dest.split(/[\\/]/).pop() || dest;
    const isTxt = fileName.toLowerCase().endsWith(".txt") || (!fileName.includes(".") && ext === "txt");
    const modeNote = isTxt ? (includeTitles ? " (titles + URLs)" : " (URLs only)") : "";
    const msg = `Exported ${items.length} ${label} to ${fileName}${modeNote}`;
    setStatus(msg);
    showToast(msg, "success");
  } catch (err) {
    showToast(String(err), "error");
  }
}

export function removeSelectedItems() {
  const checked = state.items.filter((i) => i.selected);
  const removed = checked.length > 0 ? checked : getFocusedItem() ? [getFocusedItem()!] : [];
  if (removed.length === 0) return;
  state.removedStack.push(removed);
  const removedSet = new Set(removed);
  state.items = state.items.filter((i) => !removedSet.has(i));
  if (getFocusedItem() && removedSet.has(getFocusedItem()!)) {
    state.focusedId = state.items[0]?.videoId ?? null;
  }
  renderExplorer();
  renderInspector();
  showToast(`Removed ${removed.length} item(s) — Ctrl+Z to undo`, "info");
}

export function bindExplorerEvents() {
  $("fetch-btn").onclick = () => void doFetch();
  $("url-input").onkeydown = (e) => {
    if (e.key === "Enter") void doFetch();
  };
  $("clear-url-btn").onclick = () => {
    $<HTMLInputElement>("url-input").value = "";
    $<HTMLInputElement>("url-input").focus();
  };
  $("stop-btn").onclick = async () => {
    await invoke("stop_fetch");
    setStatus("Fetch cancelled");
    showToast("Fetch cancelled", "warning");
  };
  $("save-bm-btn").onclick = async () => {
    const url = $<HTMLInputElement>("url-input").value.trim();
    if (!url) return showToast("Enter or fetch a channel URL first.", "info");
    const name = state.channel?.name || url;
    state.bookmarks = state.bookmarks.filter((b) => b.url !== url);
    state.bookmarks.unshift({ name, url });
    await invoke("save_bookmarks", { bookmarks: state.bookmarks });
    syncSearchSourceCounts();
    showToast(`Saved bookmark: ${name.slice(0, 36)}`, "success");
  };
  $("exp-to-search-btn").onclick = openLoadedInSearch;
  $("empty-go-search-btn").onclick = () => appBus.switchView("search");

  $("pro-toggle").onclick = async () => {
    state.settings.proMode = !state.settings.proMode;
    $("pro-track").classList.toggle("on", state.settings.proMode);
    $("pro-bar").classList.toggle("hidden", !state.settings.proMode);
    await invoke("save_settings", { settings: state.settings });
  };

  // Filter & Duration
  let filterTimer: number | null = null;
  $("filter-input").oninput = (e) => {
    state.filterText = (e.target as HTMLInputElement).value;
    if (filterTimer) window.clearTimeout(filterTimer);
    filterTimer = window.setTimeout(renderExplorer, 80);
  };
  $("dur-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-dur]");
    if (!btn?.dataset.dur) return;
    state.durationFilter = btn.dataset.dur as DurationFilter;
    document.querySelectorAll<HTMLButtonElement>("#dur-nav .seg-btn").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderExplorer();
  };
  $("content-tab").onchange = (e) => (state.contentTab = (e.target as HTMLSelectElement).value);
  $("select-all-btn").onclick = () => {
    state.visible.forEach((i) => (i.selected = true));
    renderExplorer();
  };
  $("clear-sel-btn").onclick = () => {
    state.items.forEach((i) => (i.selected = false));
    renderExplorer();
  };

  // Sorting
  document.querySelectorAll<HTMLElement>("[data-sort]").forEach((th) => {
    th.onclick = () => {
      const col = th.dataset.sort as typeof state.sortCol;
      if (state.sortCol === col) state.sortDesc = !state.sortDesc;
      else {
        state.sortCol = col;
        state.sortDesc = col === "views" || col === "duration";
      }
      state.items.sort((a, b) => {
        let cmp = 0;
        if (col === "title") cmp = a.title.localeCompare(b.title);
        else if (col === "channel") cmp = a.channel.localeCompare(b.channel);
        else if (col === "views") cmp = (a.views ?? -1) - (b.views ?? -1);
        else if (col === "duration") cmp = (a.duration ?? -1) - (b.duration ?? -1);
        return state.sortDesc ? -cmp : cmp;
      });
      updateColumnHeadings();
      renderExplorer();
    };
  });

  // Table interactions & Context menu
  const tbody = $("video-tbody");
  tbody.onclick = (e) => {
    const target = e.target as HTMLElement;
    const tr = target.closest<HTMLTableRowElement>("tr");
    if (!tr) return;
    const vid = tr.dataset.vid!;
    const item = state.items.find((i) => i.videoId === vid);
    if (!item) return;
    if (target.classList.contains("row-checkbox")) {
      item.selected = (target as HTMLInputElement).checked;
      updateSelectionPill();
      return;
    }
    state.focusedId = vid;
    tbody.querySelectorAll("tr.focused").forEach((r) => r.classList.remove("focused"));
    tr.classList.add("focused");
    renderInspector();
  };
  tbody.ondblclick = () => {
    const item = getFocusedItem();
    if (item?.url) openUrl(item.url);
  };
  tbody.oncontextmenu = (e) => {
    e.preventDefault();
    const tr = (e.target as HTMLElement).closest<HTMLTableRowElement>("tr");
    if (tr?.dataset.vid) {
      state.focusedId = tr.dataset.vid;
      tbody.querySelectorAll("tr.focused").forEach((r) => r.classList.remove("focused"));
      tr.classList.add("focused");
      renderInspector();
    }
    const menu = $("ctx-menu");
    menu.classList.add("open");
    const w = menu.offsetWidth || 210;
    const h = menu.offsetHeight || 370;
    menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, e.clientX))}px`;
    menu.style.top = `${Math.max(8, Math.min(window.innerHeight - h - 8, e.clientY))}px`;
  };
  document.addEventListener("click", () => $("ctx-menu").classList.remove("open"));
  $("ctx-menu").onclick = (e) => {
    const act = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]")?.dataset.act;
    const item = getFocusedItem();
    if (!act) return;
    if (act === "dl-sel") {
      const checked = state.items.filter((i) => i.selected);
      void doDownload(checked.length ? checked : item ? [item] : []);
    } else if (act === "formats") void appBus.openFormatPicker(item);
    else if (act === "ai") void appBus.runAiSummary(item);
    else if (act === "open" && item?.url) openUrl(item.url);
    else if (act === "copy-url" && item?.url) {
      navigator.clipboard.writeText(item.url);
      showToast("URL copied", "info");
    } else if (act === "copy-title" && item?.title) {
      navigator.clipboard.writeText(item.title);
      showToast("Title copied", "info");
    } else if (act === "thumb") void saveThumbnailAction(item);
    else if (act === "txt") void saveTranscriptAction(item, "txt");
    else if (act === "srt") void saveTranscriptAction(item, "srt");
    else if (act === "index-tx") {
      const checked = state.items.filter((i) => i.selected);
      const targetItems = checked.length ? checked : item ? [item] : [];
      if (targetItems.length === 0) {
        showToast("Select a video first.", "info");
        return;
      }
      void appBus.indexTranscripts(targetItems);
    } else if (act === "comments") void exportCommentsAction(item);
    else if (act === "remove") removeSelectedItems();
  };

  // Inspector buttons & hover scrubbing
  attachHoverScrub($("insp-thumb"), "#insp-thumb", () => {
    const item = getFocusedItem();
    if (!item) return null;
    const baseSrc =
      item.thumbnailUrl ||
      (item.videoId.length === 11 ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : "");
    if (!baseSrc) return null;
    return { videoId: item.videoId, duration: item.duration, baseSrc };
  });
  $("insp-ai-btn").onclick = () => void appBus.runAiSummary(getFocusedItem());
  $("insp-formats-btn").onclick = () => void appBus.openFormatPicker(getFocusedItem());
  $("insp-thumb-btn").onclick = () => void saveThumbnailAction(getFocusedItem());
  $("insp-comments-btn").onclick = () => void exportCommentsAction(getFocusedItem());
  $("insp-txt-btn").onclick = () => void saveTranscriptAction(getFocusedItem(), "txt");
  $("insp-srt-btn").onclick = () => void saveTranscriptAction(getFocusedItem(), "srt");
  $("insp-index-tx-btn").onclick = () => {
    const item = getFocusedItem();
    if (!item) {
      showToast("Select a video first.", "info");
      return;
    }
    void appBus.indexTranscripts([item]);
  };
  $("insp-open-btn").onclick = () => {
    const item = getFocusedItem();
    if (item?.url) openUrl(item.url);
  };

  // Bottom dock
  $("preset-select").onchange = (e) => {
    state.preset = (e.target as HTMLSelectElement).value;
    const searchPreset = document.getElementById("search-preset-select") as HTMLSelectElement | null;
    if (searchPreset) searchPreset.value = state.preset;
  };
  $("dl-sel-btn").onclick = () => void doDownload(state.items.filter((i) => i.selected));
  $("dl-all-btn").onclick = () => void doDownload(state.visible);

  const runImportUrls = async () => {
    await ensureSettingsSynced();
    const picked = await openDialog({ filters: [{ name: "Text URL list", extensions: ["txt"] }] });
    if (typeof picked !== "string") return;
    state.fetching = true;
    $<HTMLButtonElement>("stop-btn").disabled = false;
    setStatus("Importing URLs…");
    syncGlobalProgress();
    try {
      const resp = await invoke<FetchResponse>("import_url_file", { path: picked });
      const offset = state.items.length;
      const added = resp.items.map((it, i) => ({ ...it, index: offset + i + 1, selected: false }));
      state.items.push(...added);
      state.channel = resp.channel;
      if (!state.focusedId && state.items.length) state.focusedId = state.items[0].videoId;
      renderExplorer();
      renderInspector();
      showToast(`Imported ${added.length} video(s)`, "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      state.fetching = false;
      $<HTMLButtonElement>("stop-btn").disabled = true;
      syncGlobalProgress();
    }
  };
  $("import-btn").onclick = () => void runImportUrls();
  $("empty-import-btn").onclick = () => void runImportUrls();

  $("export-btn").onclick = () => {
    const selectedVisible = state.visible.filter((i) => i.selected);
    if (selectedVisible.length > 0) {
      void exportItemsAction(selectedVisible, "selected video(s)");
    } else {
      void exportItemsAction(state.visible, "visible video(s)");
    }
  };

  $("index-tx-btn").onclick = () => {
    const selected = state.items.filter((i) => i.selected);
    const targets = selected.length > 0 ? selected : state.visible;
    if (targets.length === 0) {
      showToast("Load or select one or more videos first.", "info");
      return;
    }
    void appBus.indexTranscripts(targets);
  };
  $("batch-txt-btn").onclick = () => void saveBatchSubs(state.items.filter((i) => i.selected), "txt");
  $("batch-srt-btn").onclick = () => void saveBatchSubs(state.items.filter((i) => i.selected), "srt");
}
