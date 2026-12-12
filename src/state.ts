import { invoke } from "@tauri-apps/api/core";
import { ProgressBarStatus, getCurrentWindow } from "@tauri-apps/api/window";
import type {
  AiCatalogPreflight,
  AiPreflight,
  AiSearchResult,
  AiSummaryResult,
  AiThemesResult,
  AiUsageSummary,
  AiVideoMatch,
  AnalyticsSummary,
  AppSettings,
  Bookmark,
  ChannelInfo,
  DownloadJob,
  FormatInfo,
  PathStat,
  ToolStatus,
  TranscriptIndexEntry,
  TranscriptIndexProgress,
  TranscriptSearchResponse,
  VideoItem,
} from "./types";

export type ViewKey = "search" | "transcripts" | "explorer" | "library" | "queue" | "analytics" | "settings";
export const ALL_VIEWS: ViewKey[] = ["search", "transcripts", "explorer", "library", "queue", "analytics", "settings"];
export type DurationFilter = "all" | "short" | "medium" | "long";
export type SearchDurationFilter = "any" | "short" | "medium" | "long" | "hour";
export type SearchSource = "youtube" | "loaded" | "bookmarks";
export type SearchMode = "ai" | "local";
export type SearchSort = "relevance" | "views" | "shortest" | "longest";

export interface AppState {
  view: ViewKey;
  sidebarCollapsed: boolean;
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

  // Search Engine View state
  searchSource: SearchSource;
  searchMode: SearchMode;
  searchExpandAi: boolean;
  searchLimit: number;
  searchDuration: SearchDurationFilter;
  searchTypeFilter: "all" | "no-shorts" | "no-live";
  searchSort: SearchSort;
  searchLayout: "grid" | "list";
  searchQuery: string;
  searchItems: VideoItem[];
  searchSelectedIds: Set<string>;
  searchResult: AiSearchResult | null;
  searchMatchMap: Map<string, AiVideoMatch>;
  searchMatchesOnly: boolean;
  searchThemes: AiThemesResult | null;
  searchActiveTopic: string | null;
  searchPreflight: AiCatalogPreflight | null;
  searchPendingItems: VideoItem[];
  searchPendingQuery: string;

  // AI Summary Modal & Quota state
  aiTitle: string;
  aiUrl: string;
  aiStyle: string;
  aiText: string;
  aiBusy: boolean;
  aiUsage: AiUsageSummary | null;
  aiPendingItem: VideoItem | null;
  aiPendingForce: boolean;
  aiLastPreflight: AiPreflight | null;
  aiLastResult: AiSummaryResult | null;
  settingsDirty: boolean;
  gemKeyVisible: boolean;
  formatItem: VideoItem | null;
  formats: FormatInfo[];

  // Library view
  libraryFilter: string;
  libraryType: "all" | "video" | "audio" | "clip";
  librarySort: "newest" | "oldest" | "title" | "size";
  libraryLayout: "grid" | "list";
  libraryStats: Map<string, PathStat>;

  // Transcript search view
  txQuery: string;
  txResult: TranscriptSearchResponse | null;
  txIndex: TranscriptIndexEntry[];
  txProgress: TranscriptIndexProgress | null;
  txSearching: boolean;
  txShowManager: boolean;

  miniMode: boolean;
}

export const DEFAULT_SETTINGS: AppSettings = {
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
  geminiModel: "gemini-3.5-flash-lite",
  aiThinkingLevel: "minimal",
  aiMaxOutputTokens: 1024,
  aiMaxTranscriptChars: 24000,
  aiEnableCache: true,
  aiConfirmBeforeSend: true,
  aiDailyRequestLimit: 20,
  aiDailyTokenLimit: 150000,
  ollamaUrl: "http://localhost:11434",
  ollamaModel: "llama3.2",
  onboardingDone: false,
  windowEffect: "none",
};

export const state: AppState = {
  view: "search",
  sidebarCollapsed: false,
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

  searchSource: "youtube",
  searchMode: "ai",
  searchExpandAi: false,
  searchLimit: 30,
  searchDuration: "any",
  searchTypeFilter: "all",
  searchSort: "relevance",
  searchLayout: "grid",
  searchQuery: "",
  searchItems: [],
  searchSelectedIds: new Set(),
  searchResult: null,
  searchMatchMap: new Map(),
  searchMatchesOnly: true,
  searchThemes: null,
  searchActiveTopic: null,
  searchPreflight: null,
  searchPendingItems: [],
  searchPendingQuery: "",

  aiTitle: "",
  aiUrl: "",
  aiStyle: "bullets",
  aiText: "",
  aiBusy: false,
  aiUsage: null,
  aiPendingItem: null,
  aiPendingForce: false,
  aiLastPreflight: null,
  aiLastResult: null,
  settingsDirty: false,
  gemKeyVisible: false,
  formatItem: null,
  formats: [],

  libraryFilter: "",
  libraryType: "all",
  librarySort: "newest",
  libraryLayout: "grid",
  libraryStats: new Map(),

  txQuery: "",
  txResult: null,
  txIndex: [],
  txProgress: null,
  txSearching: false,
  txShowManager: false,

  miniMode: false,
};

export const ACTIVE_STATUSES = new Set(["queued", "downloading", "processing"]);

export const appBus: {
  switchView: (view: ViewKey) => void;
  openAiSettings: () => void;
  renderSearch: () => void;
  renderExplorer: () => void;
  renderInspector: () => void;
  renderQueue: () => void;
  renderAnalytics: () => void;
  renderSettingsTab: () => void;
  updateAiUsageKpis: () => void;
  openFormatPicker: (item: VideoItem | null) => Promise<void>;
  runAiSummary: (item: VideoItem | null, style?: string, forceRefresh?: boolean, requireClick?: boolean) => Promise<void>;
  doDownload: (items: VideoItem[], formatId?: string | null, presetOverride?: string) => Promise<void>;
  doFetch: () => Promise<void>;
  openBookmarksDrawer: () => void;
  applyTranslations: () => void;
  saveBatchSubs: (items: VideoItem[], fmt: "txt" | "srt") => Promise<void>;
  exportItems: (items: VideoItem[], label?: string) => Promise<void>;
  indexTranscripts: (items: VideoItem[], force?: boolean) => Promise<void>;
  openTranscriptSearch: (query?: string) => void;
  renderLibrary: () => void;
  renderTranscripts: () => void;
  renderMini: () => void;
  toggleMiniMode: () => Promise<void>;
  openPalette: () => void;
  openOnboarding: () => void;
} = {
  switchView: () => {},
  openAiSettings: () => {},
  renderSearch: () => {},
  renderExplorer: () => {},
  renderInspector: () => {},
  renderQueue: () => {},
  renderAnalytics: () => {},
  renderSettingsTab: () => {},
  updateAiUsageKpis: () => {},
  openFormatPicker: async () => {},
  runAiSummary: async () => {},
  doDownload: async () => {},
  doFetch: async () => {},
  openBookmarksDrawer: () => {},
  applyTranslations: () => {},
  saveBatchSubs: async () => {},
  exportItems: async () => {},
  indexTranscripts: async () => {},
  openTranscriptSearch: () => {},
  renderLibrary: () => {},
  renderTranscripts: () => {},
  renderMini: () => {},
  toggleMiniMode: async () => {},
  openPalette: () => {},
  openOnboarding: () => {},
};

export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export function esc(s: string): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function fmtDuration(sec: number | null): string {
  if (sec === null || sec === undefined) return "—";
  const total = Math.max(0, Math.floor(sec));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtViewsShort(views: number | null): string {
  if (views === null || views === undefined) return "—";
  if (views >= 1_000_000) return `${(views / 1_000_000).toFixed(1)}M views`;
  if (views >= 1_000) return `${Math.round(views / 1_000)}K views`;
  return `${views.toLocaleString()} views`;
}

export function fmtUploadDate(raw: string | null): string {
  if (!raw || raw.length !== 8) return "";
  return `${raw.slice(0, 4)}-${raw.slice(4, 6)}-${raw.slice(6, 8)}`;
}

export function fmtBytes(bytes: number | null): string {
  if (!bytes || bytes <= 0) return "—";
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(2)} GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${Math.round(bytes / 1e3)} KB`;
}

export function fmtUsd(usd: number): string {
  if (!Number.isFinite(usd) || usd <= 0) return "$0.00";
  if (usd < 0.0001) return "<$0.0001";
  if (usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(3)}`;
}

export function parseTimestamp(raw: string): number | null {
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

export function showToast(message: string, level: "info" | "success" | "warning" | "error" = "info") {
  const stack = $("toast-container");
  if (!stack) return;
  const el = document.createElement("div");
  el.className = `toast ${level}`;
  el.textContent = message;
  stack.appendChild(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transform = "translateY(8px)";
    el.style.transition = "opacity 160ms ease, transform 160ms ease";
    setTimeout(() => el.remove(), 170);
  }, 3400);
}

export function setStatus(msg: string) {
  const el = document.getElementById("status-text");
  if (el) el.textContent = msg;
}

export function syncGlobalProgress() {
  const bar = document.getElementById("global-progress");
  const fill = document.getElementById("global-progress-fill");
  if (!bar || !fill) return;
  if (state.busyCount > 0 || state.fetching) {
    bar.classList.add("indeterminate");
    fill.style.width = "";
    syncTaskbarProgress("busy", 0);
    return;
  }
  bar.classList.remove("indeterminate");
  const active = [...state.jobs.values()].filter((j) => j.status === "downloading" || j.status === "processing");
  const queued = [...state.jobs.values()].some((j) => j.status === "queued");
  if (active.length > 0) {
    const avg = active.reduce((acc, j) => acc + (j.progress || 0), 0) / active.length;
    fill.style.width = `${Math.min(100, Math.max(2, avg))}%`;
    syncTaskbarProgress("progress", avg);
  } else if (!queued && state.txProgress && state.txProgress.total > 0) {
    const pct = (state.txProgress.done / state.txProgress.total) * 100;
    fill.style.width = `${Math.min(100, Math.max(2, pct))}%`;
    syncTaskbarProgress("progress", pct);
  } else {
    fill.style.width = "0%";
    syncTaskbarProgress(queued ? "busy" : "idle", 0);
  }
}

// Windows taskbar progress + window title (only pushes changes to avoid IPC spam)
let lastTaskbarKey = "";
const BASE_TITLE = "YouTube Swiss Knife";
function syncTaskbarProgress(mode: "idle" | "busy" | "progress", pct: number) {
  const rounded = Math.round(Math.min(100, Math.max(0, pct)));
  const key = mode === "progress" ? `p${rounded}` : mode;
  if (key === lastTaskbarKey) return;
  lastTaskbarKey = key;
  try {
    const win = getCurrentWindow();
    if (mode === "progress") {
      void win.setProgressBar({ status: ProgressBarStatus.Normal, progress: Math.max(1, rounded) }).catch(() => {});
      void win.setTitle(`${rounded}% · ${BASE_TITLE}`).catch(() => {});
    } else if (mode === "busy") {
      void win.setProgressBar({ status: ProgressBarStatus.Indeterminate }).catch(() => {});
      void win.setTitle(BASE_TITLE).catch(() => {});
    } else {
      void win.setProgressBar({ status: ProgressBarStatus.None }).catch(() => {});
      void win.setTitle(BASE_TITLE).catch(() => {});
    }
  } catch {
    // not running inside Tauri (e.g. vite preview)
  }
}

export function ytThumb(videoId: string, quality: "mq" | "hq" = "mq"): string {
  return videoId && videoId.length === 11 ? `https://i.ytimg.com/vi/${videoId}/${quality}default.jpg` : "";
}

export function fmtClock(sec: number): string {
  return fmtDuration(Math.floor(sec));
}

export function isAiConfigured(): boolean {
  const p = state.settings.aiProvider;
  if (p === "gemini") return state.settings.geminiApiKey.trim().length > 0;
  return p === "ollama";
}

export function updateSidebarAiStatus() {
  const dot = document.getElementById("dot-ai");
  const lbl = document.getElementById("lbl-ai-status");
  if (!dot || !lbl) return;
  const p = state.settings.aiProvider;
  const st = state.aiUsage?.stats;
  if (p === "gemini") {
    const hasKey = state.settings.geminiApiKey.trim().length > 0;
    dot.className = `dot ${hasKey ? "ok" : "warn"}`;
    if (!hasKey) {
      lbl.textContent = "Gemini · Add key";
    } else if (state.settings.aiDailyRequestLimit > 0 && st) {
      lbl.textContent = `Gemini · ${st.todayRequests}/${state.settings.aiDailyRequestLimit} today`;
    } else {
      lbl.textContent = `Gemini · ${state.settings.geminiModel.replace("gemini-", "")}`;
    }
  } else if (p === "ollama") {
    dot.className = "dot ok";
    lbl.textContent = `Ollama · ${state.settings.ollamaModel}`;
  } else {
    dot.className = "dot warn";
    lbl.textContent = "AI Off · Setup";
  }
}

export function updateSaveSettingsButton() {
  const btn = document.getElementById("save-settings-btn");
  if (!btn) return;
  btn.textContent = state.settingsDirty ? "Save Settings *" : "Save Settings";
}

let settingsDirtyVersion = 0;
let settingsSyncInFlight: Promise<void> | null = null;

export function markSettingsDirty() {
  settingsDirtyVersion += 1;
  state.settingsDirty = true;
  updateSaveSettingsButton();
}

export async function ensureSettingsSynced() {
  if (!state.settingsDirty) return;
  if (settingsSyncInFlight) {
    await settingsSyncInFlight;
    if (!state.settingsDirty) return;
  }
  const run = (async () => {
    while (state.settingsDirty) {
      const ver = settingsDirtyVersion;
      try {
        await invoke("save_settings", { settings: state.settings });
        if (ver === settingsDirtyVersion) {
          state.settingsDirty = false;
          updateSaveSettingsButton();
        }
      } catch {
        // non-fatal
        break;
      }
    }
  })();
  settingsSyncInFlight = run;
  try {
    await run;
  } finally {
    if (settingsSyncInFlight === run) {
      settingsSyncInFlight = null;
    }
  }
}

export async function refreshAiUsage(rerenderIfVisible = true) {
  try {
    state.aiUsage = await invoke<AiUsageSummary>("get_ai_usage");
    updateSidebarAiStatus();
    if (rerenderIfVisible && state.view === "settings" && state.settingsTab === "ai") {
      appBus.updateAiUsageKpis();
    }
  } catch {
    // non-fatal
  }
}
