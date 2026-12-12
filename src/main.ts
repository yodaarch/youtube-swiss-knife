import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { bindMiniEvents, renderMini, renderMiniShell, toggleMiniMode } from "./components/mini";
import { bindPaletteEvents, closePalette, openPalette, renderPaletteShell } from "./components/palette";
import { bindWizardEvents, closeOnboarding, openOnboarding, renderWizardShell } from "./components/wizard";
import { createTranslator } from "./i18n";
import { bindModalEvents, openBookmarksDrawer, openFormatPicker, runAiSummary } from "./modals";
import {
  $,
  ACTIVE_STATUSES,
  ALL_VIEWS,
  DEFAULT_SETTINGS,
  appBus,
  ensureSettingsSynced,
  refreshAiUsage,
  setStatus,
  showToast,
  state,
  syncGlobalProgress,
  updateSaveSettingsButton,
  updateSidebarAiStatus,
} from "./state";
import type { ViewKey } from "./state";
import { AI_STYLES, DOWNLOAD_PRESETS, applyAppearance } from "./themes";
import type { AppSettings, Bookmark, DownloadJob, ToolStatus, TranscriptIndexProgress } from "./types";
import { bindAnalyticsEvents, renderAnalytics, renderAnalyticsViewShell } from "./views/analytics";
import {
  bindExplorerEvents,
  doDownload,
  doFetch,
  exportItemsAction,
  getFocusedItem,
  removeSelectedItems,
  renderExplorer,
  renderExplorerViewShell,
  renderInspector,
  saveBatchSubs,
  updateColumnHeadings,
} from "./views/explorer";
import {
  bindLibraryEvents,
  refreshLibraryStats,
  renderLibrary,
  renderLibraryDeleteModalShell,
  renderLibraryViewShell,
} from "./views/library";
import { bindQueueEvents, renderQueue, renderQueueViewShell } from "./views/queue";
import {
  bindSearchEvents,
  renderSearchView,
  renderSearchViewShell,
  syncSearchSourceCounts,
} from "./views/search";
import {
  bindSettingsEvents,
  renderSettingsTab,
  renderSettingsViewShell,
  updateAiUsageKpis,
} from "./views/settings";
import {
  bindTranscriptsEvents,
  indexTranscriptsFlow,
  openTranscriptSearch,
  refreshTranscriptIndex,
  renderTranscriptViewerModalShell,
  renderTranscripts,
  renderTranscriptsViewShell,
} from "./views/transcripts";

function buildShell() {
  const t = createTranslator(state.settings.language);
  $("app").innerHTML = `
  <div class="shell">
    <!-- Collapsible Left Sidebar -->
    <aside id="sidebar" class="sidebar">
      <div class="brand-row">
        <div class="brand">
          <div class="brand-mark">▶</div>
          <span class="hide-when-rail" data-i18n="appName">${t("appName")}</span>
        </div>
        <button id="rail-toggle-btn" class="rail-toggle-btn" type="button" title="Collapse / Expand sidebar">‹</button>
      </div>

      <nav class="side-nav" id="main-nav">
        <button class="side-nav-btn active" data-view="search" title="Visual Search Engine" type="button">
          <span class="side-nav-icon">🔍</span>
          <span class="side-nav-label hide-when-rail" data-i18n="navSearch">${t("navSearch")}</span>
        </button>
        <button class="side-nav-btn" data-view="transcripts" title="Search inside Transcripts (0 AI tokens)" type="button">
          <span class="side-nav-icon">💬</span>
          <span class="side-nav-label hide-when-rail" data-i18n="navTranscripts">${t("navTranscripts")}</span>
        </button>
        <button class="side-nav-btn" data-view="explorer" title="Channel / Playlist Explorer" type="button">
          <span class="side-nav-icon">📺</span>
          <span class="side-nav-label hide-when-rail" data-i18n="navExplorer">${t("navExplorer")}</span>
        </button>
        <button class="side-nav-btn" data-view="library" title="Downloaded Media Library" type="button">
          <span class="side-nav-icon">📚</span>
          <span class="side-nav-label hide-when-rail" data-i18n="navLibrary">${t("navLibrary")}</span>
        </button>
        <button class="side-nav-btn" data-view="queue" title="Download Queue &amp; History" type="button">
          <span class="side-nav-icon">⬇</span>
          <span class="side-nav-label hide-when-rail" data-i18n="navQueue">${t("navQueue")}</span>
          <span id="queue-badge" class="badge-count" style="display:none">0</span>
        </button>
        <button class="side-nav-btn" data-view="analytics" title="Channel &amp; Search Analytics" type="button">
          <span class="side-nav-icon">📊</span>
          <span class="side-nav-label hide-when-rail" data-i18n="navAnalytics">${t("navAnalytics")}</span>
        </button>
        <button class="side-nav-btn" id="open-bm-btn" title="Saved Bookmarks" type="button">
          <span class="side-nav-icon">★</span>
          <span class="side-nav-label hide-when-rail" data-i18n="bookmarks">${t("bookmarks")}</span>
        </button>
        <button class="side-nav-btn" data-view="settings" title="Settings &amp; AI Quota" type="button">
          <span class="side-nav-icon">⚙</span>
          <span class="side-nav-label hide-when-rail" data-i18n="navSettings">${t("navSettings")}</span>
        </button>
      </nav>

      <div class="sidebar-footer">
        <div class="sidebar-quick-row">
          <button id="open-palette-btn" class="sidebar-quick-btn" type="button" title="Command Palette (Ctrl+K)">
            <span class="side-nav-icon">⌘</span>
            <span class="sidebar-quick-label hide-when-rail" data-i18n="cmdPalette">${t("cmdPalette")}</span>
            <kbd class="palette-kbd hide-when-rail">Ctrl+K</kbd>
          </button>
          <button id="mini-toggle-btn" class="sidebar-quick-btn" type="button" title="Toggle Always-on-Top Mini Mode">
            <span class="side-nav-icon">🗗</span>
            <span class="sidebar-quick-label hide-when-rail" data-i18n="miniMode">${t("miniMode")}</span>
          </button>
        </div>

        <button id="sidebar-ai-pill" class="ai-status-pill" type="button" title="Open AI &amp; Quota settings">
          <span id="dot-ai" class="dot warn"></span>
          <span id="lbl-ai-status" class="hide-when-rail" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">AI Off · Setup</span>
        </button>

        <div class="engine-box hide-when-rail">
          <div class="engine-dots">
            <span class="engine-dot-item"><span id="dot-ytdlp" class="dot warn"></span><span id="lbl-ytdlp">yt-dlp …</span></span>
            <span class="engine-dot-item"><span id="dot-js" class="dot warn"></span><span id="lbl-js">JS</span></span>
            <span class="engine-dot-item"><span id="dot-ffmpeg" class="dot warn"></span><span>ffmpeg</span></span>
          </div>
          <button id="repair-btn" class="btn btn-xs" style="width:100%" data-i18n="verifyRepair" type="button">${t("verifyRepair")}</button>
        </div>
      </div>
    </aside>

    <!-- Full-Height Main Column -->
    <div class="main-column">
      <main class="workspace">
        <section id="view-search" class="view active">${renderSearchViewShell()}</section>
        <section id="view-transcripts" class="view">${renderTranscriptsViewShell()}</section>
        <section id="view-explorer" class="view">${renderExplorerViewShell(t)}</section>
        <section id="view-library" class="view">${renderLibraryViewShell()}</section>
        <section id="view-queue" class="view">${renderQueueViewShell()}</section>
        <section id="view-analytics" class="view">${renderAnalyticsViewShell()}</section>
        <section id="view-settings" class="view">${renderSettingsViewShell()}</section>
      </main>

      <footer class="statusbar">
        <span id="status-text" class="status-text">Ready</span>
        <div id="global-progress" class="global-progress">
          <div id="global-progress-fill" class="global-progress-fill"></div>
        </div>
      </footer>
    </div>
  </div>

  <!-- Format Picker Modal -->
  <div id="format-backdrop" class="backdrop">
    <div class="modal">
      <div class="modal-header">
        <div id="format-modal-title" class="modal-title">Inspect Streams &amp; Formats</div>
        <button id="format-close-btn" class="btn btn-sm" type="button">✕</button>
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
              <th style="width:92px;text-align:end">Size</th>
              <th style="width:104px;text-align:end">Action</th>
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
          <button id="ai-regen-btn" class="btn btn-sm" type="button">Regenerate</button>
          <button id="ai-copy-btn" class="btn btn-sm" type="button">Copy</button>
          <button id="ai-save-btn" class="btn btn-primary btn-sm" type="button">Save .md</button>
          <button id="ai-close-btn" class="btn btn-sm" type="button">✕</button>
        </div>
      </div>
      <div class="modal-body">
        <div id="ai-meta-bar" class="ai-meta-bar hidden"></div>
        <div id="ai-confirm-card" class="ai-confirm-card hidden"></div>
        <pre id="ai-summary-text" class="summary-pre"></pre>
      </div>
    </div>
  </div>

  <!-- Bookmarks Slide-in Drawer -->
  <div id="bm-backdrop" class="drawer-backdrop">
    <div class="drawer">
      <div class="modal-header">
        <div class="modal-title">Saved Bookmarks</div>
        <button id="bm-close-btn" class="btn btn-sm" type="button">✕</button>
      </div>
      <div style="padding:10px 14px;border-bottom:1px solid var(--border)">
        <input id="bm-search" class="input input-sm" placeholder="Search bookmarks…" />
      </div>
      <div id="bm-list" class="modal-body"></div>
    </div>
  </div>

  <!-- Right-Click Context Menu -->
  <div id="ctx-menu" class="ctx-menu">
    <button class="ctx-item" data-act="dl-sel" type="button">⬇ Download Selected</button>
    <button class="ctx-item" data-act="formats" type="button">🎛 Pick Exact Format…</button>
    <button class="ctx-item" data-act="ai" type="button">✨ AI Summary</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" data-act="open" type="button">↗ Open in Browser</button>
    <button class="ctx-item" data-act="copy-url" type="button">🔗 Copy URL</button>
    <button class="ctx-item" data-act="copy-title" type="button">📋 Copy Title</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" data-act="thumb" type="button">🖼 Save HD Thumbnail</button>
    <button class="ctx-item" data-act="index-tx" type="button">💬 Index for Transcript Search</button>
    <button class="ctx-item" data-act="txt" type="button">📄 Transcript (.txt)</button>
    <button class="ctx-item" data-act="srt" type="button">💬 Subtitles (.srt)</button>
    <button class="ctx-item" data-act="comments" type="button">💭 Export Comments</button>
    <div class="ctx-sep"></div>
    <button class="ctx-item" data-act="remove" style="color:var(--danger)" type="button">🗑 Remove</button>
  </div>

  ${renderMiniShell()}
  ${renderLibraryDeleteModalShell()}
  ${renderTranscriptViewerModalShell()}
  ${renderPaletteShell()}
  ${renderWizardShell()}

  <!-- Toast Stack -->
  <div id="toast-container" class="toast-container"></div>
  `;
}

function applyTranslations() {
  const t = createTranslator(state.settings.language);
  const lang = state.settings.language || "en";
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === "ar" ? "rtl" : "ltr";
  document.querySelectorAll<HTMLElement>("[data-i18n]").forEach((el) => {
    const key = el.dataset.i18n!;
    el.textContent = t(key);
  });
  $<HTMLInputElement>("url-input").placeholder = t("urlPlaceholder");
  $<HTMLInputElement>("filter-input").placeholder = t("filterPlaceholder");
  const txInp = document.getElementById("tx-query-input") as HTMLInputElement | null;
  if (txInp) txInp.placeholder = t("txPlaceholder");
  updateColumnHeadings();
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
  if (state.view === "settings" && view !== "settings" && state.settingsDirty) {
    void ensureSettingsSynced();
  }
  state.view = view;
  document.querySelectorAll<HTMLButtonElement>("#main-nav .side-nav-btn[data-view]").forEach((b) => {
    b.classList.toggle("active", b.dataset.view === view);
  });
  ALL_VIEWS.forEach((v) => {
    $(`view-${v}`).classList.toggle("active", v === view);
  });
  if (view === "search") renderSearchView();
  if (view === "transcripts") {
    renderTranscripts();
    if (state.txIndex.length === 0) void refreshTranscriptIndex();
  }
  if (view === "library") {
    renderLibrary();
    void refreshLibraryStats();
  }
  if (view === "analytics") void renderAnalytics();
  if (view === "queue") renderQueue();
  if (view === "settings") {
    renderSettingsTab();
    updateSaveSettingsButton();
    if (state.settingsTab === "ai") void refreshAiUsage(true);
  }
}

function openAiSettings() {
  state.settingsTab = "ai";
  document.querySelectorAll<HTMLButtonElement>("#settings-sub-nav .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.stab === "ai")
  );
  switchView("settings");
}

function bindShellEvents() {
  $("main-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-view]");
    if (btn?.dataset.view) switchView(btn.dataset.view as ViewKey);
  };

  $("open-bm-btn").onclick = openBookmarksDrawer;
  $("open-palette-btn").onclick = openPalette;
  $("mini-toggle-btn").onclick = () => void toggleMiniMode();
  $("sidebar-ai-pill").onclick = openAiSettings;

  $("rail-toggle-btn").onclick = () => {
    const sb = $("sidebar");
    const isFocus = state.settings.uiTemplate === "focus";
    const isVisuallyCollapsed =
      sb.classList.contains("collapsed") || (isFocus && !sb.classList.contains("force-open"));
    state.sidebarCollapsed = !isVisuallyCollapsed;
    sb.classList.toggle("collapsed", state.sidebarCollapsed);
    sb.classList.toggle("force-open", !state.sidebarCollapsed && isFocus);
    $("rail-toggle-btn").textContent = state.sidebarCollapsed ? "›" : "‹";
  };

  $("repair-btn").onclick = async () => {
    state.busyCount++;
    setStatus("Checking & updating yt-dlp & ffmpeg…");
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

  // Global keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if ($("wizard-backdrop")?.classList.contains("open")) return;
      if ($("palette-backdrop").classList.contains("open")) {
        closePalette();
      } else {
        openPalette();
      }
      return;
    }

    if (e.key === "Escape") {
      if ($("palette-backdrop").classList.contains("open")) {
        e.preventDefault();
        e.stopPropagation();
        closePalette();
        return;
      }
      if ($("wizard-backdrop").classList.contains("open")) {
        e.preventDefault();
        e.stopPropagation();
        closeOnboarding();
        return;
      }
      let closedOverlay = false;
      for (const id of [
        "tx-viewer-backdrop",
        "lib-delete-backdrop",
        "format-backdrop",
        "ai-backdrop",
        "bm-backdrop",
        "ctx-menu",
      ]) {
        const el = document.getElementById(id);
        if (el?.classList.contains("open")) {
          el.classList.remove("open");
          closedOverlay = true;
        }
      }
      if (state.searchPreflight) {
        state.searchPreflight = null;
        renderSearchView();
        closedOverlay = true;
      }
      if (closedOverlay) return;
    }

    const tag = (document.activeElement as HTMLElement)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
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
  // Wire cross-module bus before building UI
  appBus.switchView = switchView;
  appBus.openAiSettings = openAiSettings;
  appBus.renderSearch = renderSearchView;
  appBus.renderExplorer = renderExplorer;
  appBus.renderInspector = renderInspector;
  appBus.renderQueue = renderQueue;
  appBus.renderAnalytics = () => void renderAnalytics();
  appBus.renderSettingsTab = renderSettingsTab;
  appBus.updateAiUsageKpis = updateAiUsageKpis;
  appBus.openFormatPicker = openFormatPicker;
  appBus.runAiSummary = runAiSummary;
  appBus.doDownload = doDownload;
  appBus.doFetch = doFetch;
  appBus.openBookmarksDrawer = openBookmarksDrawer;
  appBus.applyTranslations = applyTranslations;
  appBus.saveBatchSubs = saveBatchSubs;
  appBus.exportItems = exportItemsAction;
  appBus.indexTranscripts = indexTranscriptsFlow;
  appBus.openTranscriptSearch = openTranscriptSearch;
  appBus.renderLibrary = renderLibrary;
  appBus.renderTranscripts = renderTranscripts;
  appBus.renderMini = renderMini;
  appBus.toggleMiniMode = toggleMiniMode;
  appBus.openPalette = openPalette;
  appBus.openOnboarding = openOnboarding;

  // Live OS dark/light updates when theme === "system"
  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (state.settings.theme === "system") {
      void applyAppearance(state.settings.theme, state.settings.uiTemplate, state.settings.windowEffect || "none");
    }
  });

  buildShell();
  bindShellEvents();
  bindSearchEvents();
  bindTranscriptsEvents();
  bindExplorerEvents();
  bindLibraryEvents();
  bindQueueEvents();
  bindAnalyticsEvents();
  bindSettingsEvents();
  bindModalEvents();
  bindMiniEvents();
  bindPaletteEvents();
  bindWizardEvents();

  // Live backend events
  await listen<{ count: number; message: string }>("fetch-progress", (e) => {
    setStatus(e.payload.message);
  });
  await listen<{ message: string }>("tool-progress", (e) => {
    setStatus(e.payload.message);
  });
  await listen<TranscriptIndexProgress>("transcript-index-progress", (e) => {
    state.txProgress = e.payload;
    setStatus(
      `Indexing transcripts (${e.payload.done}/${e.payload.total}): ${e.payload.currentTitle || "…"}`
    );
    syncGlobalProgress();
    if (state.view === "transcripts") renderTranscripts();
  });
  await listen<boolean>("queue-cleared", () => {
    for (const [id, j] of [...state.jobs.entries()]) {
      if (!ACTIVE_STATUSES.has(j.status)) state.jobs.delete(id);
    }
    renderQueue();
    if (state.view === "library") renderLibrary();
    if (state.miniMode) renderMini();
    syncGlobalProgress();
  });
  await listen<DownloadJob>("queue-update", (e) => {
    const job = e.payload;
    const prev = state.jobs.get(job.jobId)?.status;
    state.jobs.set(job.jobId, job);
    renderQueue();
    if (state.miniMode) renderMini();
    syncGlobalProgress();
    if (job.status === "completed" && prev !== "completed") {
      if (state.view === "library") {
        renderLibrary();
        void refreshLibraryStats();
      }
      if (state.settings.notifyOnComplete) {
        showToast(`Downloaded: ${job.title.slice(0, 44)}`, "success");
      }
      setStatus(`Completed: ${job.title}`);
    } else if (job.status === "failed" && prev !== "failed") {
      showToast(`Failed: ${job.title.slice(0, 40)}`, "error");
      setStatus(`Failed: ${job.errorMessage || job.title}`);
    } else if (job.status === "downloading") {
      setStatus(
        `Downloading ${Math.round(job.progress)}%${job.speed ? ` · ${job.speed}` : ""}${job.eta ? ` · ETA ${job.eta}` : ""} — ${job.title}`
      );
    }
  });

  try {
    const [settings, bookmarks, jobs, tools] = await invoke<
      [AppSettings, Bookmark[], DownloadJob[], ToolStatus]
    >("get_initial_state");
    state.settings = { ...DEFAULT_SETTINGS, ...settings };
    state.bookmarks = bookmarks;
    state.tools = tools;
    state.jobs.clear();
    for (const j of jobs) state.jobs.set(j.jobId, j);
    state.preset = DOWNLOAD_PRESETS.includes(state.settings.defaultPreset)
      ? state.settings.defaultPreset
      : "1080p MP4";
    $<HTMLSelectElement>("preset-select").value = state.preset;
    $<HTMLSelectElement>("search-preset-select").value = state.preset;
    $("pro-track").classList.toggle("on", state.settings.proMode);
    $("pro-bar").classList.toggle("hidden", !state.settings.proMode);

    const sb = $("sidebar");
    state.sidebarCollapsed = state.settings.uiTemplate === "focus";
    sb.classList.remove("force-open");
    sb.classList.toggle("collapsed", state.sidebarCollapsed);
    $("rail-toggle-btn").textContent = state.sidebarCollapsed ? "›" : "‹";

    await applyAppearance(state.settings.theme, state.settings.uiTemplate, state.settings.windowEffect || "none");
    applyTranslations();
    renderTools();
    renderQueue();
    syncSearchSourceCounts();
    renderSearchView();
    await refreshAiUsage(false);
    updateSidebarAiStatus();
    void refreshTranscriptIndex();
    if (!state.settings.onboardingDone) {
      openOnboarding();
    }

    if (!tools.ytdlpReady || !tools.ffmpegReady) {
      setStatus("Missing media tools — click Verify / Update in the sidebar to auto-install yt-dlp & ffmpeg");
      showToast("Click Verify / Update to auto-install yt-dlp & ffmpeg", "warning");
    } else {
      setStatus("Ready — native Rust + WebView2 engine");
    }
  } catch (err) {
    setStatus(`Startup note: ${err}`);
  }
}

void init();
