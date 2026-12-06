import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import { createTranslator } from "./i18n";
import {
  AI_STYLES,
  DOWNLOAD_PRESETS,
  FILENAME_PRESETS,
  THEME_LIST,
  UI_TEMPLATES,
  applyThemeAndTemplate,
} from "./themes";
import type {
  AnalyticsSummary,
  AppSettings,
  Bookmark,
  ChannelInfo,
  DownloadJob,
  FetchResponse,
  FormatInfo,
  ToolStatus,
  VideoItem,
} from "./types";

type ViewKey = "explorer" | "queue" | "analytics" | "settings";
type DurationFilter = "all" | "short" | "medium" | "long";

interface State {
  view: ViewKey;
  queueTab: "active" | "history";
  settingsTab: "appearance" | "downloads" | "network" | "ai";
  settings: AppSettings;
  bookmarks: Bookmark[];
  tools: ToolStatus;
  channel: ChannelInfo | null;
  items: VideoItem[];
  visible: VideoItem[];
  focusedId: string | null;
  removedStack: VideoItem[][];
  jobs: Map<string, DownloadJob>;
  filterText: string;
  durationFilter: DurationFilter;
  contentTab: string;
  preset: string;
  sortCol: "title" | "channel" | "views" | "duration" | null;
  sortDesc: boolean;
  fetching: boolean;
  busyCount: number;
  analytics: AnalyticsSummary | null;
  aiTitle: string;
  aiUrl: string;
  aiStyle: string;
  aiText: string;
  formatItem: VideoItem | null;
  formats: FormatInfo[];
}

const DEFAULT_SETTINGS: AppSettings = {
  theme: "obsidian",
  uiTemplate: "standard",
  language: "en",
  proMode: false,
  defaultDownloadDir: "",
  defaultPreset: "1080p MP4",
  defaultExportFormat: "csv",
  includeTitlesOnExport: true,
  maxConcurrentDownloads: 2,
  concurrentFragments: 4,
  retries: 5,
  rateLimit: "",
  useDownloadArchive: true,
  cookieSource: "none",
  cookieFilePath: "",
  proxyUrl: "",
  filenameTemplate: "%(title)s [%(id)s].%(ext)s",
  sponsorblockMode: "off",
  sponsorblockCategories: ["sponsor"],
  embedChapters: true,
  splitChapters: false,
  embedMetadata: true,
  embedThumbnail: true,
  embedSubtitles: false,
  preferredAudioLang: "default",
  preferredSubLangs: ["en", "fr", "ar", "es"],
  clipboardWatcher: true,
  notifyOnComplete: true,
  aiProvider: "none",
  geminiApiKey: "",
  geminiModel: "gemini-3.8-flash",
  ollamaUrl: "http://localhost:11434",
  ollamaModel: "llama3.2",
};

const state: State = {
  view: "explorer",
  queueTab: "active",
  settingsTab: "appearance",
  settings: { ...DEFAULT_SETTINGS },
  bookmarks: [],
  tools: {
    ytdlpReady: false,
    ytdlpVersion: "checking…",
    ytdlpPath: "",
    ffmpegReady: false,
    ffmpegDir: "",
    jsReady: false,
    jsRuntime: "",
  },
  channel: null,
  items: [],
  visible: [],
  focusedId: null,
  removedStack: [],
  jobs: new Map(),
  filterText: "",
  durationFilter: "all",
  contentTab: "All",
  preset: "1080p MP4",
  sortCol: null,
  sortDesc: false,
  fetching: false,
  busyCount: 0,
  analytics: null,
  aiTitle: "",
  aiUrl: "",
  aiStyle: "bullets",
  aiText: "",
  formatItem: null,
  formats: [],
};

const ACTIVE_STATUSES = new Set(["queued", "downloading", "processing"]);

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function fmtDuration(sec: number | null): string {
  if (sec === null || sec === undefined) return "—";
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

function fmtBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} KB`;
}

function parseTimestamp(raw: string): number | null {
  const value = raw.trim();
  if (!value) return null;
  const parts = value.split(":").map(Number);
  if (parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  if (parts.length === 1) return parts[0];
  if (parts.length === 2 && parts[1] < 60) return parts[0] * 60 + parts[1];
  if (parts.length === 3 && parts[1] < 60 && parts[2] < 60) {
    return parts[0] * 3600 + parts[1] * 60 + parts[2];
  }
  return null;
}

function showToast(message: string, level: "info" | "success" | "warning" | "error" = "info") {
  const stack = $("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${level}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(8px)";
    el.style.transition = "opacity 160ms ease, transform 160ms ease";
    setTimeout(() => el.remove(), 170);
  }, 3200);
}

function setStatus(msg: string) {
  $("status-text").textContent = msg;
}

function syncGlobalProgress() {
  const bar = $("global-progress");
  const fill = $("global-progress-fill");
  if (state.busyCount > 0 || state.fetching) {
    bar.classList.add("indeterminate");
    fill.style.width = "";
    return;
  }
  bar.classList.remove("indeterminate");
  const active = [...state.jobs.values()].filter((j) => j.status === "downloading" || j.status === "processing");
  if (active.length > 0) {
    const avg = active.reduce((acc, j) => acc + (j.progress || 0), 0) / active.length;
    fill.style.width = `${Math.min(100, Math.max(2, avg))}%`;
  } else {
    fill.style.width = "0%";
  }
}

function buildShell() {
  const t = createTranslator(state.settings.language);
  $("app").innerHTML = `
  <div class="shell">
    <!-- Top Header -->
    <header class="topbar">
      <div class="brand">
        <div class="brand-mark">▶</div>
        <span data-i18n="appName">${t("appName")}</span>
      </div>

      <div class="omnibox">
        <div class="input-wrap">
          <input id="url-input" class="input" type="text" placeholder="${esc(t("urlPlaceholder"))}" />
          <button id="clear-url-btn" class="clear-input-btn" title="Clear">✕</button>
        </div>
        <button id="fetch-btn" class="btn btn-primary btn-lg" data-i18n="fetch">${t("fetch")}</button>
        <button id="stop-btn" class="btn btn-danger btn-lg" disabled data-i18n="stop">${t("stop")}</button>
      </div>

      <div class="dock-group">
        <button id="save-bm-btn" class="btn" title="Save bookmark">★ <span data-i18n="saveBookmark">${t("saveBookmark")}</span></button>
        <button id="open-bm-btn" class="btn" data-i18n="bookmarks">${t("bookmarks")}</button>
        <div id="pro-toggle" class="switch-wrap" title="Toggle Pro Controls">
          <div id="pro-track" class="switch-track"><div class="switch-thumb"></div></div>
          <span data-i18n="pro">${t("pro")}</span>
        </div>
      </div>
    </header>

    <!-- Nav & Telemetry Strip -->
    <div class="navstrip">
      <nav class="segmented" id="main-nav">
        <button class="seg-btn active" data-view="explorer" data-i18n="navExplorer">${t("navExplorer")}</button>
        <button class="seg-btn" data-view="queue"><span data-i18n="navQueue">${t("navQueue")}</span><span id="queue-badge" class="badge-count" style="display:none">0</span></button>
        <button class="seg-btn" data-view="analytics" data-i18n="navAnalytics">${t("navAnalytics")}</button>
        <button class="seg-btn" data-view="settings" data-i18n="navSettings">${t("navSettings")}</button>
      </nav>

      <div class="telemetry">
        <span class="pill"><span id="dot-ytdlp" class="dot warn"></span><span id="lbl-ytdlp">yt-dlp …</span></span>
        <span class="pill"><span id="dot-js" class="dot warn"></span><span id="lbl-js">JS</span></span>
        <span class="pill"><span id="dot-ffmpeg" class="dot warn"></span><span>ffmpeg</span></span>
        <button id="repair-btn" class="btn btn-sm" data-i18n="verifyRepair">${t("verifyRepair")}</button>
      </div>
    </div>

    <!-- Main Workspace (GPU-accelerated opacity + transform transitions) -->
    <main class="workspace">

      <!-- VIEW 1: EXPLORER -->
      <section id="view-explorer" class="view active">
        <div class="card filter-bar">
          <input id="filter-input" class="input input-sm" style="width:220px" placeholder="${esc(t("filterPlaceholder"))}" />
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
          <button id="select-all-btn" class="btn btn-sm" data-i18n="selectAll">${t("selectAll")}</button>
          <button id="clear-sel-btn" class="btn btn-sm" data-i18n="clear">${t("clear")}</button>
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
              <div style="color:var(--text-muted);max-width:420px;line-height:1.5" data-i18n="emptySub">${t("emptySub")}</div>
              <button id="empty-import-btn" class="btn" style="margin-top:4px" data-i18n="importUrls">${t("importUrls")}</button>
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
              <button id="insp-ai-btn" class="btn btn-primary" style="width:100%">✨ <span data-i18n="aiSummary">${t("aiSummary")}</span></button>
              <button id="insp-formats-btn" class="btn" style="width:100%">🎛 <span data-i18n="formats">${t("formats")}</span></button>
              <div class="insp-grid">
                <button id="insp-thumb-btn" class="btn btn-sm" data-i18n="hdThumb">${t("hdThumb")}</button>
                <button id="insp-comments-btn" class="btn btn-sm" data-i18n="comments">${t("comments")}</button>
                <button id="insp-txt-btn" class="btn btn-sm" data-i18n="textTxt">${t("textTxt")}</button>
                <button id="insp-srt-btn" class="btn btn-sm" data-i18n="srtSub">${t("srtSub")}</button>
              </div>
              <button id="insp-open-btn" class="btn btn-ghost btn-sm" style="width:100%"><span data-i18n="openBrowser">${t("openBrowser")}</span> ↗</button>
            </div>
          </aside>
        </div>

        <div class="card dock">
          <div class="dock-row">
            <div class="dock-group">
              <button id="dl-sel-btn" class="btn btn-primary btn-lg" data-i18n="downloadSelected">${t("downloadSelected")}</button>
              <button id="dl-all-btn" class="btn btn-lg" data-i18n="downloadAll">${t("downloadAll")}</button>
              <select id="preset-select" class="select">
                ${DOWNLOAD_PRESETS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("")}
              </select>
            </div>
            <div class="dock-group">
              <button id="import-btn" class="btn" data-i18n="importUrls">${t("importUrls")}</button>
              <button id="export-btn" class="btn" data-i18n="exportList">${t("exportList")}</button>
              <button id="batch-txt-btn" class="btn" data-i18n="batchTxt">${t("batchTxt")}</button>
              <button id="batch-srt-btn" class="btn" data-i18n="batchSrt">${t("batchSrt")}</button>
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
      </section>

      <!-- VIEW 2: QUEUE & HISTORY -->
      <section id="view-queue" class="view">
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
          <div class="dock-group" style="margin-left:auto">
            <button id="clear-history-btn" class="btn btn-danger btn-sm">Clear History</button>
          </div>
        </div>

        <div class="card table-card">
          <div class="table-scroll">
            <table class="data-table">
              <thead>
                <tr>
                  <th style="width:120px">Status</th>
                  <th>Title</th>
                  <th style="width:120px">Preset</th>
                  <th style="width:170px">Progress / File</th>
                  <th style="width:125px">Speed / ETA</th>
                  <th style="width:165px;text-align:right">Actions</th>
                </tr>
              </thead>
              <tbody id="queue-tbody"></tbody>
            </table>
          </div>
        </div>
      </section>

      <!-- VIEW 3: ANALYTICS -->
      <section id="view-analytics" class="view">
        <div class="kpi-grid">
          <div class="card kpi-card"><div class="kpi-label">Loaded Videos</div><div id="kpi-a-count" class="kpi-value">0</div><div id="kpi-a-count-sub" class="kpi-sub">0 matching filter</div></div>
          <div class="card kpi-card"><div class="kpi-label">Total Views</div><div id="kpi-a-views" class="kpi-value" style="color:var(--accent)">0</div><div class="kpi-sub">Across loaded items</div></div>
          <div class="card kpi-card"><div class="kpi-label">Average Views</div><div id="kpi-a-avg" class="kpi-value">0</div><div id="kpi-a-med" class="kpi-sub">Median: 0</div></div>
          <div class="card kpi-card"><div class="kpi-label">Total Watch Time</div><div id="kpi-a-time" class="kpi-value">0:00</div><div id="kpi-a-avgdur" class="kpi-sub">Avg length: —</div></div>
        </div>

        <div class="analytics-split">
          <div class="card panel-card">
            <div class="panel-header">Top Title Keywords</div>
            <div id="analytics-keywords" class="panel-body"></div>
          </div>
          <div class="card panel-card">
            <div class="panel-header">Top Videos by Views</div>
            <div class="table-scroll">
              <table class="data-table">
                <thead>
                  <tr>
                    <th style="width:44px;text-align:center">#</th>
                    <th>Title</th>
                    <th class="col-views">Views</th>
                    <th class="col-dur">Time</th>
                  </tr>
                </thead>
                <tbody id="analytics-top-tbody"></tbody>
              </table>
            </div>
          </div>
        </div>
      </section>

      <!-- VIEW 4: SETTINGS (Integrated & Zero-Lag!) -->
      <section id="view-settings" class="view">
        <div class="card settings-header">
          <div class="segmented seg-sm" id="settings-sub-nav">
            <button class="seg-btn active" data-stab="appearance">Themes &amp; Templates</button>
            <button class="seg-btn" data-stab="downloads">Downloads &amp; Naming</button>
            <button class="seg-btn" data-stab="network">Network &amp; Auth</button>
            <button class="seg-btn" data-stab="ai">AI Summary</button>
          </div>
          <button id="save-settings-btn" class="btn btn-primary">Save Settings</button>
        </div>

        <div id="settings-body" class="settings-scroll"></div>
      </section>

    </main>

    <!-- Bottom Status & Live Progress Strip -->
    <footer class="statusbar">
      <span id="status-text" class="status-text">Ready</span>
      <div id="global-progress" class="global-progress">
        <div id="global-progress-fill" class="global-progress-fill"></div>
      </div>
    </footer>
  </div>

  <!-- Format Picker Modal -->
  <div id="format-backdrop" class="backdrop">
    <div class="modal">
      <div class="modal-header">
        <div id="format-modal-title" class="modal-title">Inspect Streams &amp; Formats</div>
        <button id="format-close-btn" class="btn btn-sm">✕</button>
      </div>
      <div class="modal-body" style="padding:0">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:74px">ID</th>
              <th style="width:65px">Ext</th>
              <th style="width:110px">Resolution</th>
              <th style="width:60px">FPS</th>
              <th>Video / Audio Codecs</th>
              <th style="width:92px;text-align:right">Size</th>
              <th style="width:104px;text-align:right">Action</th>
            </tr>
          </thead>
          <tbody id="format-tbody"></tbody>
        </table>
      </div>
    </div>
  </div>

  <!-- AI Summary Modal -->
  <div id="ai-backdrop" class="backdrop">
    <div class="modal">
      <div class="modal-header">
        <div id="ai-modal-title" class="modal-title">✨ AI Summary</div>
        <div class="dock-group">
          <select id="ai-style-select" class="select select-sm">
            ${AI_STYLES.map((s) => `<option value="${s.id}">${s.label}</option>`).join("")}
          </select>
          <button id="ai-regen-btn" class="btn btn-sm">Regenerate</button>
          <button id="ai-copy-btn" class="btn btn-sm">Copy</button>
          <button id="ai-save-btn" class="btn btn-primary btn-sm">Save .md</button>
          <button id="ai-close-btn" class="btn btn-sm">✕</button>
        </div>
      </div>
      <div class="modal-body">
        <pre id="ai-summary-text" class="summary-pre"></pre>
      </div>
    </div>
  </div>

  <!-- Bookmarks Slide-in Drawer -->
  <div id="bm-backdrop" class="drawer-backdrop">
    <div class="drawer">
      <div class="modal-header">
        <div class="modal-title">Saved Bookmarks</div>
        <button id="bm-close-btn" class="btn btn-sm">✕</button>
      </div>
      <div style="padding:10px 14px;border-bottom:1px solid var(--border)">
        <input id="bm-search" class="input input-sm" placeholder="Search bookmarks…" />
      </div>
      <div id="bm-list" class="modal-body"></div>
    </div>
  </div>

  <!-- Right-Click Context Menu -->
  <div id="ctx-menu" class="ctx-menu">
    <button class="ctx-item" data-act="dl-sel">⬇ Download Selected</button>
    <button class="ctx-item" data-act="formats">🎛 Pick Exact Format…</button>
    <button class="ctx-item" data-act="ai">✨ AI Summary</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" data-act="open">↗ Open in Browser</button>
    <button class="ctx-item" data-act="copy-url">🔗 Copy URL</button>
    <button class="ctx-item" data-act="copy-title">📋 Copy Title</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" data-act="thumb">🖼 Save HD Thumbnail</button>
    <button class="ctx-item" data-act="txt">📄 Transcript (.txt)</button>
    <button class="ctx-item" data-act="srt">💬 Subtitles (.srt)</button>
    <button class="ctx-item" data-act="comments">💭 Export Comments</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" data-act="remove" style="color:var(--danger)">🗑 Remove</button>
  </div>

  <!-- Toast Stack -->
  <div id="toast-container" class="toast-container"></div>
  `;
}

function applyTranslations() {
  const t = createTranslator(state.settings.language);
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n!;
    el.textContent = t(key);
  });
  $<HTMLInputElement>("url-input").placeholder = t("urlPlaceholder");
  $<HTMLInputElement>("filter-input").placeholder = t("filterPlaceholder");
  updateColumnHeadings();
}

function updateColumnHeadings() {
  const t = createTranslator(state.settings.language);
  const cols: Array<[State["sortCol"], string, string]> = [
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

function renderTools() {
  const s = state.tools;
  $("dot-ytdlp").className = `dot ${s.ytdlpReady ? "ok" : "err"}`;
  $("lbl-ytdlp").textContent = s.ytdlpReady ? `yt-dlp ${s.ytdlpVersion}` : "yt-dlp missing";
  $("dot-js").className = `dot ${s.jsReady ? "ok" : "warn"}`;
  $("lbl-js").textContent = s.jsReady ? `JS (${s.jsRuntime})` : "JS";
  $("dot-ffmpeg").className = `dot ${s.ffmpegReady ? "ok" : "warn"}`;
}

function switchView(view: ViewKey) {
  state.view = view;
  document.querySelectorAll<HTMLButtonElement>("#main-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  (["explorer", "queue", "analytics", "settings"] as ViewKey[]).forEach((v) => {
    $(`view-${v}`).classList.toggle("active", v === view);
  });
  if (view === "analytics") renderAnalytics();
  if (view === "queue") renderQueue();
  if (view === "settings") renderSettingsTab();
}

function matchesDuration(item: VideoItem): boolean {
  if (state.durationFilter === "all") return true;
  if (item.duration === null) return false;
  if (state.durationFilter === "short") return item.duration < 300;
  if (state.durationFilter === "medium") return item.duration >= 300 && item.duration <= 1200;
  return item.duration > 1200;
}

function renderExplorer() {
  const key = state.filterText.trim().toLowerCase();
  state.visible = state.items.filter(
    (it) =>
      (!key || it.title.toLowerCase().includes(key) || it.channel.toLowerCase().includes(key)) &&
      matchesDuration(it)
  );

  $("empty-state").classList.toggle("hidden", state.items.length > 0);

  const tbody = $("video-tbody");
  const rowsHtml = state.visible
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
  tbody.innerHTML = rowsHtml;
  updateSelectionPill();
}

function updateSelectionPill() {
  const sel = state.items.filter((i) => i.selected);
  const bytes = sel.reduce((acc, i) => acc + (i.filesizeApprox || 0), 0);
  const est = bytes > 0 ? ` · ~${fmtBytes(bytes)}` : "";
  $("selection-pill").textContent = `${sel.length} selected${est}`;
}

function getFocusedItem(): VideoItem | null {
  if (!state.focusedId) return null;
  return state.items.find((i) => i.videoId === state.focusedId) ?? null;
}

function renderInspector() {
  const item = getFocusedItem();
  const thumb = $("insp-thumb");
  if (!item) {
    thumb.innerHTML = "Select a video";
    $("insp-title").textContent = "No video selected";
    $("insp-meta").innerHTML = `<span>Channel</span><strong>—</strong><span>Views</span><strong>—</strong><span>Duration</span><strong>—</strong><span>Type</span><strong>—</strong>`;
    return;
  }
  const src = item.thumbnailUrl || (item.videoId.length === 11 ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : "");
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

function renderQueue() {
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

  const list = state.queueTab === "active" ? activeJobs : histJobs;
  const tbody = $("queue-tbody");
  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" style="text-align:center;padding:34px;color:var(--text-muted)">No ${state.queueTab === "active" ? "active downloads" : "download history"} yet.</td></tr>`;
    return;
  }

  tbody.innerHTML = list
    .map((j) => {
      const progCell = ACTIVE_STATUSES.has(j.status)
        ? `<div style="display:flex;align-items:center;gap:8px"><div class="mini-progress"><div class="mini-progress-fill" style="width:${j.progress.toFixed(1)}%"></div></div><span style="font-size:11px;width:36px;text-align:right">${Math.round(j.progress)}%</span></div>`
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
        <td style="text-align:right">${actions}</td>
      </tr>`;
    })
    .join("");
}

async function renderAnalytics() {
  if (state.items.length === 0) {
    $("kpi-a-count").textContent = "0";
    $("kpi-a-count-sub").textContent = "0 matching filter";
    $("kpi-a-views").textContent = "0";
    $("kpi-a-avg").textContent = "—";
    $("kpi-a-med").textContent = "Median: —";
    $("kpi-a-time").textContent = "0:00";
    $("kpi-a-avgdur").textContent = "Avg length: —";
    $("analytics-keywords").innerHTML = `<div style="text-align:center;padding:36px;color:var(--text-muted)">Fetch a channel, playlist, or search to view keyword trends.</div>`;
    $("analytics-top-tbody").innerHTML = "";
    return;
  }

  try {
    const res = await invoke<AnalyticsSummary>("compute_analytics", { items: state.items });
    state.analytics = res;
    $("kpi-a-count").textContent = res.count.toLocaleString();
    $("kpi-a-count-sub").textContent = `${state.visible.length.toLocaleString()} matching filter`;
    $("kpi-a-views").textContent = res.totalViews.toLocaleString();
    $("kpi-a-avg").textContent = res.averageViews !== null ? Math.round(res.averageViews).toLocaleString() : "—";
    $("kpi-a-med").textContent = `Median: ${res.medianViews !== null ? Math.round(res.medianViews).toLocaleString() : "—"}`;
    $("kpi-a-time").textContent = fmtDuration(res.totalWatchSeconds);
    $("kpi-a-avgdur").textContent = `Avg length: ${fmtDuration(res.averageDuration)}`;

    const maxKw = res.topKeywords[0]?.count || 1;
    $("analytics-keywords").innerHTML = res.topKeywords
      .map(
        (k) => `<div class="kw-row">
          <div class="kw-word">${esc(k.word)}</div>
          <div class="kw-track"><div class="kw-fill" style="width:${(k.count / maxKw) * 100}%"></div></div>
          <div class="kw-count">${k.count}</div>
        </div>`
      )
      .join("");

    const top = [...state.items].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, 15);
    $("analytics-top-tbody").innerHTML = top
      .map(
        (item, idx) => `<tr data-top-url="${esc(item.url)}">
          <td style="text-align:center;color:var(--accent);font-weight:700">#${idx + 1}</td>
          <td title="${esc(item.title)}">${esc(item.title)}</td>
          <td class="col-views">${item.views !== null ? item.views.toLocaleString() : "—"}</td>
          <td class="col-dur">${fmtDuration(item.duration)}</td>
        </tr>`
      )
      .join("");
  } catch (err) {
    showToast(String(err), "error");
  }
}

function renderSettingsTab() {
  const s = state.settings;
  const host = $("settings-body");

  if (state.settingsTab === "appearance") {
    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">Color Theme  <span style="color:var(--text-muted);font-weight:400;font-size:12px">(instant live preview)</span></div>
        <div class="theme-grid">
          ${THEME_LIST.map(
            (th) => `<button class="theme-card ${s.theme === th.id ? "selected" : ""}" data-pick-theme="${th.id}">
              <span class="swatch" style="background:${th.bg}"><span class="swatch-dot" style="background:${th.accent}"></span></span>
              <span>${th.label}</span>
            </button>`
          ).join("")}
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">UI Layout Template  <span style="color:var(--text-muted);font-weight:400;font-size:12px">(instant live preview)</span></div>
        <div class="template-grid">
          ${UI_TEMPLATES.map(
            (tp) => `<button class="tpl-card ${s.uiTemplate === tp.id ? "selected" : ""}" data-pick-tpl="${tp.id}">
              <div class="tpl-title">${tp.label}</div>
              <div class="tpl-desc">${tp.description}</div>
            </button>`
          ).join("")}
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">Language, Storage &amp; Defaults</div>
        <div class="field">
          <label>Default Download Folder</label>
          <div style="display:flex;gap:8px">
            <input id="set-dl-dir" class="input" value="${esc(s.defaultDownloadDir)}" />
            <button id="browse-dl-dir" class="btn">Browse</button>
          </div>
        </div>
        <div class="form-grid-3">
          <div class="field">
            <label>Language</label>
            <select id="set-lang" class="select">
              <option value="en" ${s.language === "en" ? "selected" : ""}>English (EN)</option>
              <option value="fr" ${s.language === "fr" ? "selected" : ""}>Français (FR)</option>
              <option value="ar" ${s.language === "ar" ? "selected" : ""}>العربية (AR)</option>
            </select>
          </div>
          <div class="field">
            <label>Default Preset</label>
            <select id="set-preset" class="select">
              ${DOWNLOAD_PRESETS.map((p) => `<option value="${esc(p)}" ${s.defaultPreset === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Default Export Format</label>
            <select id="set-export" class="select">
              ${["csv", "json", "txt", "md"].map((f) => `<option value="${f}" ${s.defaultExportFormat === f ? "selected" : ""}>.${f.toUpperCase()}</option>`).join("")}
            </select>
          </div>
        </div>
        <label class="check-row"><input id="set-include-titles" type="checkbox" ${s.includeTitlesOnExport ? "checked" : ""} /> Include titles in .txt exports</label>
        <label class="check-row"><input id="set-notify" type="checkbox" ${s.notifyOnComplete ? "checked" : ""} /> Notify when downloads finish</label>
      </div>
    `;

    host.querySelectorAll<HTMLButtonElement>("[data-pick-theme]").forEach((btn) => {
      btn.onclick = () => {
        state.settings.theme = btn.dataset.pickTheme!;
        applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate);
        host.querySelectorAll("[data-pick-theme]").forEach((b) => b.classList.toggle("selected", b === btn));
      };
    });
    host.querySelectorAll<HTMLButtonElement>("[data-pick-tpl]").forEach((btn) => {
      btn.onclick = () => {
        state.settings.uiTemplate = btn.dataset.pickTpl!;
        applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate);
        host.querySelectorAll("[data-pick-tpl]").forEach((b) => b.classList.toggle("selected", b === btn));
      };
    });
    $("browse-dl-dir").onclick = async () => {
      const picked = await openDialog({ directory: true, defaultPath: state.settings.defaultDownloadDir || undefined });
      if (typeof picked === "string") {
        $<HTMLInputElement>("set-dl-dir").value = picked;
        state.settings.defaultDownloadDir = picked;
      }
    };
    $("set-dl-dir").oninput = (e) => (state.settings.defaultDownloadDir = (e.target as HTMLInputElement).value.trim());
    $("set-lang").onchange = (e) => {
      state.settings.language = (e.target as HTMLSelectElement).value;
      applyTranslations();
    };
    $("set-preset").onchange = (e) => {
      state.settings.defaultPreset = (e.target as HTMLSelectElement).value;
      state.preset = state.settings.defaultPreset;
      $<HTMLSelectElement>("preset-select").value = state.preset;
    };
    $("set-export").onchange = (e) => (state.settings.defaultExportFormat = (e.target as HTMLSelectElement).value);
    $("set-include-titles").onchange = (e) => (state.settings.includeTitlesOnExport = (e.target as HTMLInputElement).checked);
    $("set-notify").onchange = (e) => (state.settings.notifyOnComplete = (e.target as HTMLInputElement).checked);
  } else if (state.settingsTab === "downloads") {
    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">Performance &amp; Speed Limit</div>
        <div class="form-grid-3">
          <div class="field">
            <label>Concurrent Downloads (1–4)</label>
            <select id="set-workers" class="select">
              ${[1, 2, 3, 4].map((n) => `<option value="${n}" ${s.maxConcurrentDownloads === n ? "selected" : ""}>${n}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Concurrent Fragments (1–16)</label>
            <input id="set-frags" class="input" type="number" min="1" max="16" value="${s.concurrentFragments}" />
          </div>
          <div class="field">
            <label>Speed Limit (e.g. 5M, empty = unlimited)</label>
            <input id="set-rate" class="input" placeholder="Unlimited" value="${esc(s.rateLimit)}" />
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Retry Count</label>
            <input id="set-retries" class="input" type="number" min="0" max="20" value="${s.retries}" />
          </div>
          <div class="field">
            <label>Preferred Audio Language</label>
            <select id="set-alang" class="select">
              ${["default", "en", "fr", "ar", "es", "de", "ja"].map((l) => `<option value="${l}" ${s.preferredAudioLang === l ? "selected" : ""}>${l}</option>`).join("")}
            </select>
          </div>
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">Post-Processing, Metadata &amp; SponsorBlock</div>
        <div class="form-grid">
          <label class="check-row"><input id="set-chapters" type="checkbox" ${s.embedChapters ? "checked" : ""} /> Embed chapters</label>
          <label class="check-row"><input id="set-split" type="checkbox" ${s.splitChapters ? "checked" : ""} /> Split into chapter files</label>
          <label class="check-row"><input id="set-meta" type="checkbox" ${s.embedMetadata ? "checked" : ""} /> Embed metadata</label>
          <label class="check-row"><input id="set-thumb" type="checkbox" ${s.embedThumbnail ? "checked" : ""} /> Embed cover thumbnail</label>
          <label class="check-row"><input id="set-subs" type="checkbox" ${s.embedSubtitles ? "checked" : ""} /> Download &amp; embed subtitles</label>
          <label class="check-row"><input id="set-archive" type="checkbox" ${s.useDownloadArchive ? "checked" : ""} /> Skip videos in download archive</label>
        </div>
        <div class="form-grid-3">
          <div class="field">
            <label>SponsorBlock</label>
            <select id="set-sb-mode" class="select">
              ${["off", "mark", "remove"].map((m) => `<option value="${m}" ${s.sponsorblockMode === m ? "selected" : ""}>${m}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>SponsorBlock Categories</label>
            <input id="set-sb-cats" class="input" value="${esc(s.sponsorblockCategories.join(", "))}" />
          </div>
          <div class="field">
            <label>Subtitle Languages</label>
            <input id="set-sub-langs" class="input" value="${esc(s.preferredSubLangs.join(", "))}" />
          </div>
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">Filename Template &amp; Archive</div>
        <div class="form-grid">
          <div class="field">
            <label>Template Preset</label>
            <select id="set-fn-preset" class="select">
              ${FILENAME_PRESETS.map((p) => `<option value="${esc(p.template)}" ${s.filenameTemplate === p.template ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Custom Filename Template</label>
            <input id="set-fn-tpl" class="input" value="${esc(s.filenameTemplate)}" />
          </div>
        </div>
        <div id="fn-preview" style="font-size:12px;color:var(--text-muted)"></div>
        <div class="dock-group">
          <button id="open-archive-btn" class="btn btn-sm">Open archive.txt</button>
          <button id="reset-archive-btn" class="btn btn-danger btn-sm">Reset Archive</button>
        </div>
      </div>
    `;

    const updateFnPreview = () => {
      const raw = $<HTMLInputElement>("set-fn-tpl").value;
      const rendered = raw
        .replace("%(title)s", "Video Title")
        .replace("%(id)s", "dQw4w9WgXcQ")
        .replace("%(ext)s", "mp4")
        .replace("%(channel)s", "Channel")
        .replace("%(upload_date)s", "20261206")
        .replace("%(playlist_index)02d", "01");
      $("fn-preview").textContent = `Preview: ${rendered}`;
    };
    updateFnPreview();
    $("set-fn-preset").onchange = (e) => {
      const v = (e.target as HTMLSelectElement).value;
      $<HTMLInputElement>("set-fn-tpl").value = v;
      state.settings.filenameTemplate = v;
      updateFnPreview();
    };
    $("set-fn-tpl").oninput = (e) => {
      state.settings.filenameTemplate = (e.target as HTMLInputElement).value;
      updateFnPreview();
    };
    $("set-workers").onchange = (e) => (state.settings.maxConcurrentDownloads = Number((e.target as HTMLSelectElement).value));
    $("set-frags").oninput = (e) => (state.settings.concurrentFragments = Math.max(1, Math.min(16, Number((e.target as HTMLInputElement).value) || 4)));
    $("set-rate").oninput = (e) => (state.settings.rateLimit = (e.target as HTMLInputElement).value.trim());
    $("set-retries").oninput = (e) => (state.settings.retries = Math.max(0, Number((e.target as HTMLInputElement).value) || 0));
    $("set-alang").onchange = (e) => (state.settings.preferredAudioLang = (e.target as HTMLSelectElement).value);
    $("set-chapters").onchange = (e) => (state.settings.embedChapters = (e.target as HTMLInputElement).checked);
    $("set-split").onchange = (e) => (state.settings.splitChapters = (e.target as HTMLInputElement).checked);
    $("set-meta").onchange = (e) => (state.settings.embedMetadata = (e.target as HTMLInputElement).checked);
    $("set-thumb").onchange = (e) => (state.settings.embedThumbnail = (e.target as HTMLInputElement).checked);
    $("set-subs").onchange = (e) => (state.settings.embedSubtitles = (e.target as HTMLInputElement).checked);
    $("set-archive").onchange = (e) => (state.settings.useDownloadArchive = (e.target as HTMLInputElement).checked);
    $("set-sb-mode").onchange = (e) => (state.settings.sponsorblockMode = (e.target as HTMLSelectElement).value);
    $("set-sb-cats").oninput = (e) =>
      (state.settings.sponsorblockCategories = (e.target as HTMLInputElement).value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean));
    $("set-sub-langs").oninput = (e) =>
      (state.settings.preferredSubLangs = (e.target as HTMLInputElement).value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean));
    $("open-archive-btn").onclick = () => invoke("open_archive_file");
    $("reset-archive-btn").onclick = async () => {
      await invoke("reset_archive_file");
      showToast("Download archive cleared", "info");
    };
  } else if (state.settingsTab === "network") {
    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">Authentication Cookies</div>
        <div style="font-size:12px;color:var(--text-muted)">Used for private, age-restricted, or members-only videos across Fetch, Downloads, Transcripts, and Comments.</div>
        <div class="form-grid">
          <div class="field">
            <label>Cookie Source</label>
            <select id="set-cookie-src" class="select">
              ${["none", "chrome", "firefox", "edge", "brave", "file"].map((c) => `<option value="${c}" ${s.cookieSource === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>cookies.txt File Path</label>
            <div style="display:flex;gap:6px">
              <input id="set-cookie-file" class="input" placeholder="Path to cookies.txt" value="${esc(s.cookieFilePath)}" />
              <button id="browse-cookie" class="btn">Choose</button>
            </div>
          </div>
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">Proxy</div>
        <div class="field">
          <label>HTTP / SOCKS Proxy URL (optional)</label>
          <input id="set-proxy" class="input" placeholder="socks5://127.0.0.1:1080" value="${esc(s.proxyUrl)}" />
        </div>
      </div>
    `;
    $("set-cookie-src").onchange = (e) => (state.settings.cookieSource = (e.target as HTMLSelectElement).value);
    $("set-cookie-file").oninput = (e) => (state.settings.cookieFilePath = (e.target as HTMLInputElement).value.trim());
    $("set-proxy").oninput = (e) => (state.settings.proxyUrl = (e.target as HTMLInputElement).value.trim());
    $("browse-cookie").onclick = async () => {
      const picked = await openDialog({ filters: [{ name: "Cookie files", extensions: ["txt"] }] });
      if (typeof picked === "string") {
        $<HTMLInputElement>("set-cookie-file").value = picked;
        state.settings.cookieFilePath = picked;
      }
    };
  } else {
    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">AI Summary Provider</div>
        <div style="font-size:12px;color:var(--text-muted)">Transcripts are sent only when you click AI Summary. Ollama keeps everything 100% local on your machine.</div>
        <div class="field" style="max-width:260px">
          <label>Active Provider</label>
          <select id="set-ai-prov" class="select">
            ${["none", "gemini", "ollama"].map((p) => `<option value="${p}" ${s.aiProvider === p ? "selected" : ""}>${p}</option>`).join("")}
          </select>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Gemini API Key</label>
            <input id="set-gem-key" class="input" type="password" placeholder="Paste API key" value="${esc(s.geminiApiKey)}" />
          </div>
          <div class="field">
            <label>Gemini Model</label>
            <input id="set-gem-model" class="input" value="${esc(s.geminiModel)}" />
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Ollama Server URL</label>
            <input id="set-oll-url" class="input" value="${esc(s.ollamaUrl)}" />
          </div>
          <div class="field">
            <label>Ollama Model</label>
            <input id="set-oll-model" class="input" value="${esc(s.ollamaModel)}" />
          </div>
        </div>
      </div>
    `;
    $("set-ai-prov").onchange = (e) => (state.settings.aiProvider = (e.target as HTMLSelectElement).value);
    $("set-gem-key").oninput = (e) => (state.settings.geminiApiKey = (e.target as HTMLInputElement).value.trim());
    $("set-gem-model").oninput = (e) => (state.settings.geminiModel = (e.target as HTMLInputElement).value.trim() || "gemini-3.8-flash");
    $("set-oll-url").oninput = (e) => (state.settings.ollamaUrl = (e.target as HTMLInputElement).value.trim() || "http://localhost:11434");
    $("set-oll-model").oninput = (e) => (state.settings.ollamaModel = (e.target as HTMLInputElement).value.trim() || "llama3.2");
  }
}

// --------------------------------------------------------------- Actions
async function doFetch() {
  const url = $<HTMLInputElement>("url-input").value.trim();
  if (!url) return;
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
  switchView("explorer");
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
    renderExplorer();
    renderInspector();
    const msg = `Loaded ${state.items.length} video(s)` + (resp.warnings.length ? ` (${resp.warnings.length} warning(s))` : "");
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

async function doDownload(items: VideoItem[], formatId: string | null = null) {
  if (items.length === 0) {
    showToast("Select one or more videos first.", "info");
    return;
  }
  let clipStart: number | null = null;
  let clipEnd: number | null = null;
  if (state.settings.proMode) {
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
  if (state.preset === "Clip to GIF" && (clipStart === null || clipEnd === null)) {
    showToast("Enable Pro mode and enter clip start & end times for GIFs.", "warning");
    return;
  }
  try {
    const created = await invoke<DownloadJob[]>("enqueue_downloads", {
      items,
      preset: formatId ? `Custom (${formatId})` : state.preset,
      formatId,
      clipStart,
      clipEnd,
    });
    for (const j of created) state.jobs.set(j.jobId, j);
    renderQueue();
    syncGlobalProgress();
    showToast(`Queued ${created.length} download(s)`, "info");
    switchView("queue");
    state.queueTab = "active";
    document.querySelectorAll<HTMLButtonElement>("#queue-sub-nav .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.qtab === "active"));
    renderQueue();
  } catch (err) {
    showToast(String(err), "error");
  }
}

async function openFormatPicker(item: VideoItem | null) {
  if (!item) {
    showToast("Select a video first.", "info");
    return;
  }
  state.formatItem = item;
  $("format-modal-title").textContent = `Streams — ${item.title.slice(0, 56)}`;
  $("format-tbody").innerHTML = `<tr><td colspan="7" style="text-align:center;padding:30px;color:var(--text-muted)">Inspecting available streams…</td></tr>`;
  $("format-backdrop").classList.add("open");
  state.busyCount++;
  syncGlobalProgress();
  try {
    const list = await invoke<FormatInfo[]>("fetch_formats", { url: item.url });
    state.formats = list;
    $("format-tbody").innerHTML = list
      .map((f) => {
        const codecs = f.isAudioOnly
          ? `Audio · ${esc(f.acodec)}${f.abr ? ` (${Math.round(f.abr)}k)` : ""}`
          : f.isVideoOnly
            ? `Video · ${esc(f.vcodec)} (+ best audio)`
            : `${esc(f.vcodec)} + ${esc(f.acodec)}`;
        return `<tr>
          <td style="font-weight:700;color:var(--accent)">${esc(f.formatId)}</td>
          <td>${esc(f.ext)}</td>
          <td>${esc(f.resolution)}</td>
          <td style="color:var(--text-muted)">${f.fps ? Math.round(f.fps) : "—"}</td>
          <td style="color:var(--text-muted)" title="${esc(f.note)}">${codecs}</td>
          <td style="text-align:right;font-variant-numeric:tabular-nums">${fmtBytes(f.filesize)}</td>
          <td style="text-align:right"><button class="btn btn-primary btn-sm" data-dl-fmt="${esc(f.formatId)}">Download</button></td>
        </tr>`;
      })
      .join("");
  } catch (err) {
    $("format-tbody").innerHTML = `<tr><td colspan="7" style="text-align:center;padding:24px;color:var(--danger)">${esc(String(err))}</td></tr>`;
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

async function runAiSummary(item: VideoItem | null, style = state.aiStyle) {
  if (!item) {
    showToast("Select a video first.", "info");
    return;
  }
  if (state.settings.aiProvider !== "gemini" && state.settings.aiProvider !== "ollama") {
    showToast("Choose Gemini or Ollama in Settings → AI Summary first.", "warning");
    switchView("settings");
    state.settingsTab = "ai";
    document.querySelectorAll<HTMLButtonElement>("#settings-sub-nav .seg-btn").forEach((b) => b.classList.toggle("active", b.dataset.stab === "ai"));
    renderSettingsTab();
    return;
  }
  state.aiTitle = item.title;
  state.aiUrl = item.url;
  state.aiStyle = style;
  $<HTMLSelectElement>("ai-style-select").value = style;
  $("ai-modal-title").textContent = `✨ AI Summary — ${item.title.slice(0, 48)}`;
  $("ai-summary-text").textContent = "Fetching transcript and generating summary…";
  $("ai-backdrop").classList.add("open");
  state.busyCount++;
  syncGlobalProgress();
  try {
    const text = await invoke<string>("summarize_video", { url: item.url, style });
    state.aiText = text;
    $("ai-summary-text").textContent = text;
  } catch (err) {
    $("ai-summary-text").textContent = `Error: ${err}`;
    showToast(String(err), "error");
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

async function saveTranscriptAction(item: VideoItem | null, fmt: "txt" | "srt") {
  if (!item) return showToast("Select a video first.", "info");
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
    await invoke("save_thumbnail", { videoId: item.videoId, fallbackUrl: item.thumbnailUrl, destination: dest });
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
    const count = await invoke<number>("export_comments", { url: item.url, destination: dest, maxComments: 1000 });
    showToast(`Exported ${count} comments`, "success");
    setStatus(`Exported ${count} comments`);
  } catch (err) {
    showToast(String(err), "error");
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

function renderBookmarksDrawer() {
  const q = $<HTMLInputElement>("bm-search").value.trim().toLowerCase();
  const list = state.bookmarks.filter((b) => !q || b.name.toLowerCase().includes(q) || b.url.toLowerCase().includes(q));
  const host = $("bm-list");
  if (list.length === 0) {
    host.innerHTML = `<div style="text-align:center;padding:34px;color:var(--text-muted)">No saved bookmarks yet.</div>`;
    return;
  }
  host.innerHTML = list
    .map((b) => {
      const realIdx = state.bookmarks.indexOf(b);
      return `<div class="bm-card">
        <div style="min-width:0;flex:1">
          <div style="font-weight:700;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.name)}</div>
          <div style="font-size:11px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(b.url)}</div>
        </div>
        <div class="dock-group">
          <button class="btn btn-primary btn-sm" data-bm-fetch="${realIdx}">Fetch</button>
          <button class="btn btn-sm" data-bm-del="${realIdx}">✕</button>
        </div>
      </div>`;
    })
    .join("");
}

function removeSelectedItems() {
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

function bindEvents() {
  // Navigation
  $("main-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-view]");
    if (btn?.dataset.view) switchView(btn.dataset.view as ViewKey);
  };

  // Topbar
  $("fetch-btn").onclick = doFetch;
  $("url-input").onkeydown = (e) => {
    if (e.key === "Enter") doFetch();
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

  // Pro toggle
  $("pro-toggle").onclick = async () => {
    state.settings.proMode = !state.settings.proMode;
    $("pro-track").classList.toggle("on", state.settings.proMode);
    $("pro-bar").classList.toggle("hidden", !state.settings.proMode);
    await invoke("save_settings", { settings: state.settings });
  };

  // Repair / Update yt-dlp
  $("repair-btn").onclick = async () => {
    state.busyCount++;
    setStatus("Checking & updating yt-dlp…");
    syncGlobalProgress();
    try {
      const [msg, status] = await invoke<[string, ToolStatus]>("repair_tools");
      state.tools = status;
      renderTools();
      setStatus(msg);
      showToast(msg, "success");
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      state.busyCount = Math.max(0, state.busyCount - 1);
      syncGlobalProgress();
    }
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
    document.querySelectorAll<HTMLButtonElement>("#dur-nav .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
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
      const col = th.dataset.sort as State["sortCol"];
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

  // Table row click, double-click, checkbox, context menu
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
    menu.style.left = `${Math.min(window.innerWidth - 210, e.clientX)}px`;
    menu.style.top = `${Math.min(window.innerHeight - 310, e.clientY)}px`;
    menu.classList.add("open");
  };
  document.addEventListener("click", () => $("ctx-menu").classList.remove("open"));
  $("ctx-menu").onclick = (e) => {
    const act = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-act]")?.dataset.act;
    const item = getFocusedItem();
    if (!act) return;
    if (act === "dl-sel") {
      const checked = state.items.filter((i) => i.selected);
      doDownload(checked.length ? checked : item ? [item] : []);
    } else if (act === "formats") openFormatPicker(item);
    else if (act === "ai") runAiSummary(item);
    else if (act === "open" && item?.url) openUrl(item.url);
    else if (act === "copy-url" && item?.url) {
      navigator.clipboard.writeText(item.url);
      showToast("URL copied", "info");
    } else if (act === "copy-title" && item?.title) {
      navigator.clipboard.writeText(item.title);
      showToast("Title copied", "info");
    } else if (act === "thumb") saveThumbnailAction(item);
    else if (act === "txt") saveTranscriptAction(item, "txt");
    else if (act === "srt") saveTranscriptAction(item, "srt");
    else if (act === "comments") exportCommentsAction(item);
    else if (act === "remove") removeSelectedItems();
  };

  // Inspector buttons
  $("insp-ai-btn").onclick = () => runAiSummary(getFocusedItem());
  $("insp-formats-btn").onclick = () => openFormatPicker(getFocusedItem());
  $("insp-thumb-btn").onclick = () => saveThumbnailAction(getFocusedItem());
  $("insp-comments-btn").onclick = () => exportCommentsAction(getFocusedItem());
  $("insp-txt-btn").onclick = () => saveTranscriptAction(getFocusedItem(), "txt");
  $("insp-srt-btn").onclick = () => saveTranscriptAction(getFocusedItem(), "srt");
  $("insp-open-btn").onclick = () => {
    const item = getFocusedItem();
    if (item?.url) openUrl(item.url);
  };

  // Bottom Dock
  $("preset-select").onchange = (e) => (state.preset = (e.target as HTMLSelectElement).value);
  $("dl-sel-btn").onclick = () => doDownload(state.items.filter((i) => i.selected));
  $("dl-all-btn").onclick = () => doDownload(state.visible);

  const runImportUrls = async () => {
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
  $("import-btn").onclick = runImportUrls;
  $("empty-import-btn").onclick = runImportUrls;

  $("export-btn").onclick = async () => {
    if (!state.visible.length) return showToast("Load videos before exporting.", "info");
    const ext = state.settings.defaultExportFormat || "csv";
    const dest = await saveDialog({
      defaultPath: `youtube_export.${ext}`,
      filters: [
        { name: "CSV", extensions: ["csv"] },
        { name: "JSON", extensions: ["json"] },
        { name: "Text", extensions: ["txt"] },
        { name: "Markdown", extensions: ["md"] },
      ],
    });
    if (!dest) return;
    try {
      await invoke("export_items", { items: state.visible, destination: dest });
      showToast(`Exported ${state.visible.length} videos`, "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  const runBatchSubs = async (fmt: "txt" | "srt") => {
    const sel = state.items.filter((i) => i.selected);
    if (!sel.length) return showToast("Check one or more videos first.", "info");
    const folder = await openDialog({ directory: true, defaultPath: state.settings.defaultDownloadDir || undefined });
    if (typeof folder !== "string") return;
    state.busyCount++;
    setStatus(`Exporting ${sel.length} ${fmt.toUpperCase()} files…`);
    syncGlobalProgress();
    try {
      const [ok, fail] = await invoke<[number, number]>("batch_transcripts", { items: sel, folder, fmt });
      showToast(`Saved ${ok} transcript(s)` + (fail ? ` · ${fail} failed` : ""), fail ? "warning" : "success");
      setStatus(`Saved ${ok} transcript(s)`);
    } catch (err) {
      showToast(String(err), "error");
    } finally {
      state.busyCount = Math.max(0, state.busyCount - 1);
      syncGlobalProgress();
    }
  };
  $("batch-txt-btn").onclick = () => runBatchSubs("txt");
  $("batch-srt-btn").onclick = () => runBatchSubs("srt");

  // Queue View controls
  $("queue-sub-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-qtab]");
    if (!btn?.dataset.qtab) return;
    state.queueTab = btn.dataset.qtab as "active" | "history";
    document.querySelectorAll<HTMLButtonElement>("#queue-sub-nav .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderQueue();
  };
  $("clear-history-btn").onclick = async () => {
    await invoke("clear_history");
    for (const [id, j] of [...state.jobs.entries()]) {
      if (!ACTIVE_STATUSES.has(j.status)) state.jobs.delete(id);
    }
    renderQueue();
    showToast("Download history cleared", "info");
  };
  $("queue-tbody").onclick = async (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-qact]");
    if (!btn) return;
    const jid = btn.dataset.jid!;
    const job = state.jobs.get(jid);
    if (btn.dataset.qact === "cancel") await invoke("cancel_download", { jobId: jid });
    else if (btn.dataset.qact === "retry") {
      const nj = await invoke<DownloadJob>("retry_download", { jobId: jid });
      state.jobs.set(nj.jobId, nj);
      renderQueue();
    } else if (btn.dataset.qact === "open" && job?.filepath) await invoke("open_path", { path: job.filepath, reveal: false });
    else if (btn.dataset.qact === "reveal" && job) await invoke("open_path", { path: job.filepath || job.outputDir, reveal: true });
  };

  // Analytics top video double-click
  $("analytics-top-tbody").ondblclick = (e) => {
    const url = (e.target as HTMLElement).closest<HTMLTableRowElement>("tr")?.dataset.topUrl;
    if (url) openUrl(url);
  };

  // Settings View controls
  $("settings-sub-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-stab]");
    if (!btn?.dataset.stab) return;
    state.settingsTab = btn.dataset.stab as State["settingsTab"];
    document.querySelectorAll<HTMLButtonElement>("#settings-sub-nav .seg-btn").forEach((b) => b.classList.toggle("active", b === btn));
    renderSettingsTab();
  };
  $("save-settings-btn").onclick = async () => {
    try {
      await invoke("save_settings", { settings: state.settings });
      applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate);
      applyTranslations();
      showToast("Settings saved", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };

  // Bookmarks Drawer
  $("save-bm-btn").onclick = async () => {
    const url = $<HTMLInputElement>("url-input").value.trim();
    if (!url) return showToast("Enter or fetch a channel URL first.", "info");
    const name = state.channel?.name || url;
    state.bookmarks = state.bookmarks.filter((b) => b.url !== url);
    state.bookmarks.unshift({ name, url });
    await invoke("save_bookmarks", { bookmarks: state.bookmarks });
    showToast(`Saved bookmark: ${name.slice(0, 36)}`, "success");
  };
  $("open-bm-btn").onclick = () => {
    renderBookmarksDrawer();
    $("bm-backdrop").classList.add("open");
  };
  $("bm-close-btn").onclick = () => $("bm-backdrop").classList.remove("open");
  $("bm-backdrop").onclick = (e) => {
    if (e.target === $("bm-backdrop")) $("bm-backdrop").classList.remove("open");
  };
  $("bm-search").oninput = renderBookmarksDrawer;
  $("bm-list").onclick = async (e) => {
    const fetchBtn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-bm-fetch]");
    const delBtn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-bm-del]");
    if (fetchBtn) {
      const bm = state.bookmarks[Number(fetchBtn.dataset.bmFetch)];
      if (bm) {
        $<HTMLInputElement>("url-input").value = bm.url;
        $("bm-backdrop").classList.remove("open");
        doFetch();
      }
    } else if (delBtn) {
      state.bookmarks.splice(Number(delBtn.dataset.bmDel), 1);
      await invoke("save_bookmarks", { bookmarks: state.bookmarks });
      renderBookmarksDrawer();
    }
  };

  // Format Picker Modal
  $("format-close-btn").onclick = () => $("format-backdrop").classList.remove("open");
  $("format-backdrop").onclick = (e) => {
    if (e.target === $("format-backdrop")) $("format-backdrop").classList.remove("open");
  };
  $("format-tbody").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-dl-fmt]");
    if (btn && state.formatItem) {
      $("format-backdrop").classList.remove("open");
      doDownload([state.formatItem], btn.dataset.dlFmt!);
    }
  };

  // AI Summary Modal
  $("ai-close-btn").onclick = () => $("ai-backdrop").classList.remove("open");
  $("ai-backdrop").onclick = (e) => {
    if (e.target === $("ai-backdrop")) $("ai-backdrop").classList.remove("open");
  };
  $("ai-regen-btn").onclick = () => {
    const item = state.items.find((i) => i.url === state.aiUrl) || getFocusedItem();
    runAiSummary(item, $<HTMLSelectElement>("ai-style-select").value);
  };
  $("ai-copy-btn").onclick = () => {
    navigator.clipboard.writeText(state.aiText);
    $("ai-copy-btn").textContent = "Copied ✓";
    setTimeout(() => ($("ai-copy-btn").textContent = "Copy"), 1500);
  };
  $("ai-save-btn").onclick = async () => {
    const safe = state.aiTitle.replace(/[^a-zA-Z0-9 _-]+/g, "_").slice(0, 70) || "summary";
    const dest = await saveDialog({
      defaultPath: `${safe}_summary.md`,
      filters: [{ name: "Markdown", extensions: ["md"] }],
    });
    if (dest) {
      await invoke("write_text_file", { path: dest, content: `# ${state.aiTitle}\n\n${state.aiText}\n` });
      showToast("Summary saved as Markdown", "success");
    }
  };

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const tag = (document.activeElement as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
    if (e.key === "Escape") {
      $("format-backdrop").classList.remove("open");
      $("ai-backdrop").classList.remove("open");
      $("bm-backdrop").classList.remove("open");
      $("ctx-menu").classList.remove("open");
    }
    if (state.view !== "explorer") return;
    if (e.ctrlKey && e.key.toLowerCase() === "a") {
      e.preventDefault();
      state.visible.forEach((i) => (i.selected = true));
      renderExplorer();
    } else if (e.ctrlKey && e.key.toLowerCase() === "z") {
      e.preventDefault();
      const restored = state.removedStack.pop();
      if (restored) {
        state.items.push(...restored);
        renderExplorer();
        showToast(`Restored ${restored.length} item(s)`, "info");
      }
    } else if (e.key === "Delete") {
      removeSelectedItems();
    } else if (e.key === " ") {
      const item = getFocusedItem();
      if (item) {
        e.preventDefault();
        item.selected = !item.selected;
        renderExplorer();
      }
    }
  });
}

async function init() {
  buildShell();
  bindEvents();

  // Listen to live backend events
  await listen<{ count: number; message: string }>("fetch-progress", (e) => {
    setStatus(e.payload.message);
  });

  await listen<{ message: string }>("tool-progress", (e) => {
    setStatus(e.payload.message);
  });

  await listen<DownloadJob>("queue-update", (e) => {
    const job = e.payload;
    const prev = state.jobs.get(job.jobId)?.status;
    state.jobs.set(job.jobId, job);
    renderQueue();
    syncGlobalProgress();
    if (job.status === "completed" && prev !== "completed") {
      showToast(`Downloaded: ${job.title.slice(0, 44)}`, "success");
      setStatus(`Completed: ${job.title}`);
    } else if (job.status === "failed" && prev !== "failed") {
      showToast(`Failed: ${job.title.slice(0, 40)}`, "error");
      setStatus(`Failed: ${job.errorMessage || job.title}`);
    } else if (job.status === "downloading") {
      setStatus(`Downloading ${Math.round(job.progress)}%${job.speed ? ` · ${job.speed}` : ""}${job.eta ? ` · ETA ${job.eta}` : ""} — ${job.title}`);
    }
  });

  try {
    const [settings, bookmarks, jobs, tools] = await invoke<[AppSettings, Bookmark[], DownloadJob[], ToolStatus]>("get_initial_state");
    state.settings = { ...DEFAULT_SETTINGS, ...settings };
    state.bookmarks = bookmarks;
    state.tools = tools;
    state.jobs.clear();
    for (const j of jobs) state.jobs.set(j.jobId, j);
    state.preset = DOWNLOAD_PRESETS.includes(state.settings.defaultPreset) ? state.settings.defaultPreset : "1080p MP4";
    $<HTMLSelectElement>("preset-select").value = state.preset;
    $("pro-track").classList.toggle("on", state.settings.proMode);
    $("pro-bar").classList.toggle("hidden", !state.settings.proMode);

    applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate);
    applyTranslations();
    renderTools();
    renderQueue();
    if (!tools.ytdlpReady || !tools.ffmpegReady) {
      setStatus("Missing media tools — click Verify / Update to install yt-dlp & ffmpeg automatically");
      showToast("Click Verify / Update to auto-install yt-dlp & ffmpeg", "warning");
    } else {
      setStatus("Ready — native Rust + WebView2 engine");
    }
  } catch (err) {
    setStatus(`Startup note: ${err}`);
  }
}

init();
