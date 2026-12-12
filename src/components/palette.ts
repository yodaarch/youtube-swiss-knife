import { invoke } from "@tauri-apps/api/core";
import {
  appBus,
  ensureSettingsSynced,
  esc,
  markSettingsDirty,
  setStatus,
  showToast,
  state,
  syncGlobalProgress,
} from "../state";
import {
  THEME_LIST,
  WINDOW_EFFECTS,
  applyThemeAndTemplate,
  applyWindowEffect,
} from "../themes";
import type { FetchResponse } from "../types";

interface PaletteCommand {
  id: string;
  icon: string;
  title: string;
  subtitle: string;
  category: string;
  keywords?: string;
  hint?: string;
  run: () => void | Promise<void>;
}

let selectedIdx = 0;
let prevFocus: HTMLElement | null = null;
let currentCommands: PaletteCommand[] = [];

function detectUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || /\s/.test(trimmed)) return null;
  if (/^https?:\/\/\S+$/i.test(trimmed)) return trimmed;
  if (/^(?:www\.|m\.|music\.)?(?:youtube\.com|youtu\.be)\/\S+$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return null;
}

function isMultiItemUrl(url: string): boolean {
  return /[?&]list=|\/playlist|\/channel\/|\/c\/|\/user\/|\/@/i.test(url);
}

async function resolveUrlItems(url: string, limit: number): Promise<FetchResponse | null> {
  state.busyCount++;
  syncGlobalProgress();
  setStatus(`Resolving URL: ${url}`);
  try {
    const res = await invoke<FetchResponse>("fetch_videos", {
      url,
      limit,
      deep: false,
      contentTab: "All",
    });
    if (!res.items || res.items.length === 0) {
      showToast("No videos found at that URL.", "warning");
      return null;
    }
    return res;
  } catch (err) {
    showToast(String(err), "error");
    return null;
  } finally {
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

function goToSettingsTab(tab: "appearance" | "downloads" | "network" | "ai") {
  if (tab === "ai") {
    appBus.openAiSettings();
    return;
  }
  state.settingsTab = tab;
  document.querySelectorAll<HTMLButtonElement>("#settings-sub-nav .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.stab === tab)
  );
  if (state.view === "settings") {
    appBus.renderSettingsTab();
  } else {
    appBus.switchView("settings");
  }
}

function buildStaticCommands(): PaletteCommand[] {
  const cmds: PaletteCommand[] = [
    // Navigation
    {
      id: "nav-search",
      icon: "🔍",
      title: "Go to Search Engine",
      subtitle: "Visual Search Engine (YouTube, Loaded, Bookmarks)",
      category: "Navigate",
      keywords: "search youtube discover visual",
      run: () => appBus.switchView("search"),
    },
    {
      id: "nav-transcripts",
      icon: "💬",
      title: "Go to Search inside Transcripts",
      subtitle: "0-token local subtitle phrase & timestamp search",
      category: "Navigate",
      keywords: "transcripts subtitles captions search moments",
      run: () => appBus.switchView("transcripts"),
    },
    {
      id: "nav-explorer",
      icon: "📺",
      title: "Go to Explorer",
      subtitle: "Channel, playlist & video inspector table",
      category: "Navigate",
      keywords: "explorer channel playlist table inspector",
      run: () => appBus.switchView("explorer"),
    },
    {
      id: "nav-library",
      icon: "🗂",
      title: "Go to Library",
      subtitle: "Downloaded files on disk, stats, play & cleanup",
      category: "Navigate",
      keywords: "library files disk downloaded media",
      run: () => appBus.switchView("library"),
    },
    {
      id: "nav-queue",
      icon: "⬇",
      title: "Go to Queue & History",
      subtitle: "Active downloads and completed history",
      category: "Navigate",
      keywords: "queue downloads history progress",
      run: () => appBus.switchView("queue"),
    },
    {
      id: "nav-analytics",
      icon: "📊",
      title: "Go to Analytics",
      subtitle: "Channel & search view/keyword breakdown",
      category: "Navigate",
      keywords: "analytics stats keywords views",
      run: () => appBus.switchView("analytics"),
    },
    {
      id: "nav-settings",
      icon: "⚙",
      title: "Go to Settings",
      subtitle: "App preferences, themes, downloads & AI",
      category: "Navigate",
      keywords: "settings preferences config",
      run: () => appBus.switchView("settings"),
    },
    {
      id: "nav-set-appearance",
      icon: "🎨",
      title: "Settings: Themes & Effects",
      subtitle: "Color themes, UI templates, Windows 11 Mica/Glass, folder & language",
      category: "Settings",
      keywords: "themes mica acrylic glass layout language appearance",
      run: () => goToSettingsTab("appearance"),
    },
    {
      id: "nav-set-downloads",
      icon: "📁",
      title: "Settings: Downloads & Naming",
      subtitle: "Concurrency, SponsorBlock, metadata & filename templates",
      category: "Settings",
      keywords: "downloads naming sponsorblock archive concurrency",
      run: () => goToSettingsTab("downloads"),
    },
    {
      id: "nav-set-network",
      icon: "🌐",
      title: "Settings: Network & Auth",
      subtitle: "Browser cookies & proxy configuration",
      category: "Settings",
      keywords: "network cookies proxy auth",
      run: () => goToSettingsTab("network"),
    },
    {
      id: "nav-set-ai",
      icon: "✨",
      title: "Settings: AI & Quota",
      subtitle: "Gemini API key, Ollama local server & daily token caps",
      category: "Settings",
      keywords: "ai gemini ollama api key quota cache",
      run: () => goToSettingsTab("ai"),
    },

    // Common Actions
    {
      id: "act-mini",
      icon: "🪟",
      title: "Toggle Mini Mode",
      subtitle: state.miniMode ? "Restore full window" : "Compact always-on-top mini queue window",
      category: "Action",
      keywords: "mini mode compact window always on top",
      run: () => {
        void appBus.toggleMiniMode();
      },
    },
    {
      id: "act-bookmarks",
      icon: "★",
      title: "Open Saved Bookmarks",
      subtitle: `${state.bookmarks.length} saved channel / playlist bookmark(s)`,
      category: "Action",
      keywords: "bookmarks channels playlists saved",
      run: () => appBus.openBookmarksDrawer(),
    },
    {
      id: "act-dl-dir",
      icon: "📂",
      title: "Open Downloads Folder",
      subtitle: state.settings.defaultDownloadDir || "Default downloads directory",
      category: "Action",
      keywords: "folder directory downloads explorer open",
      run: async () => {
        try {
          await invoke<string>("open_download_dir");
        } catch (err) {
          showToast(String(err), "error");
        }
      },
    },
    {
      id: "act-pro",
      icon: "⚡",
      title: `Toggle Pro Mode (${state.settings.proMode ? "On" : "Off"})`,
      subtitle: "Show/hide limit, deep scan & clip range controls in Explorer",
      category: "Action",
      keywords: "pro mode clip limit deep scan",
      run: () => {
        state.settings.proMode = !state.settings.proMode;
        document.getElementById("pro-track")?.classList.toggle("on", state.settings.proMode);
        document.getElementById("pro-bar")?.classList.toggle("hidden", !state.settings.proMode);
        markSettingsDirty();
        void ensureSettingsSynced();
        showToast(`Pro Mode ${state.settings.proMode ? "enabled" : "disabled"}`, "info");
      },
    },
    {
      id: "act-repair",
      icon: "🔧",
      title: "Verify / Update yt-dlp & ffmpeg",
      subtitle: "Check media engines and install or repair missing tools",
      category: "Action",
      keywords: "verify repair update ytdlp ffmpeg tools",
      run: () => {
        document.getElementById("repair-btn")?.click();
      },
    },
    {
      id: "act-wizard",
      icon: "🪄",
      title: "Re-run Setup Wizard",
      subtitle: "Configure download folder, theme/effect, default preset & AI",
      category: "Action",
      keywords: "setup wizard onboarding first run",
      run: () => appBus.openOnboarding(),
    },
  ];

  // Quick Theme switchers
  for (const th of THEME_LIST) {
    cmds.push({
      id: `theme-${th.id}`,
      icon: "🎨",
      title: `Theme: ${th.label}`,
      subtitle: `Switch color theme to ${th.label}${state.settings.theme === th.id ? " (Active)" : ""}`,
      category: "Theme",
      keywords: `theme color ${th.id} ${th.label} ${th.mode}`,
      run: () => {
        state.settings.theme = th.id;
        applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate, state.settings.windowEffect);
        markSettingsDirty();
        void ensureSettingsSynced();
        if (state.view === "settings" && state.settingsTab === "appearance") {
          appBus.renderSettingsTab();
        }
        showToast(`Theme switched to ${th.label}`, "success");
      },
    });
  }

  // Quick Window Effect switchers
  for (const ef of WINDOW_EFFECTS) {
    cmds.push({
      id: `effect-${ef.id}`,
      icon: "🪟",
      title: `Window Effect: ${ef.label}`,
      subtitle: `${ef.description}${state.settings.windowEffect === ef.id ? " (Active)" : ""}`,
      category: "Effect",
      keywords: `window effect mica acrylic tabbed glass translucent ${ef.id} ${ef.label}`,
      run: () => {
        state.settings.windowEffect = ef.id;
        void applyWindowEffect(ef.id, state.settings.theme);
        markSettingsDirty();
        void ensureSettingsSynced();
        if (state.view === "settings" && state.settingsTab === "appearance") {
          appBus.renderSettingsTab();
        }
        showToast(`Window effect: ${ef.label}`, "success");
      },
    });
  }

  return cmds;
}

function buildUrlCommands(url: string, rawQuery: string): PaletteCommand[] {
  const multi = isMultiItemUrl(url);
  return [
    {
      id: "url-fetch-explorer",
      icon: "📺",
      title: "Fetch URL in Explorer",
      subtitle: url,
      category: "URL",
      hint: "Explorer",
      run: () => {
        const input = document.getElementById("url-input") as HTMLInputElement | null;
        if (input) input.value = url;
        appBus.switchView("explorer");
        void appBus.doFetch();
      },
    },
    {
      id: "url-download-now",
      icon: "⬇",
      title: `Download URL Now (${state.preset})`,
      subtitle: `Resolve ${multi ? "up to 50 items" : "video"} & enqueue immediately`,
      category: "URL",
      hint: state.preset,
      run: async () => {
        const res = await resolveUrlItems(url, multi ? 50 : 1);
        if (!res) return;
        await appBus.doDownload(res.items, null, state.preset);
      },
    },
    {
      id: "url-index-tx",
      icon: "💬",
      title: "Index Transcript for URL",
      subtitle: "Fetch subtitles locally (0 AI tokens) for phrase search",
      category: "URL",
      hint: "0 tok",
      run: async () => {
        const res = await resolveUrlItems(url, 50);
        if (!res) return;
        appBus.switchView("transcripts");
        await appBus.indexTranscripts(res.items, false);
      },
    },
    {
      id: "url-ai-summary",
      icon: "✨",
      title: "AI Summary for URL",
      subtitle: "Resolve video & open AI Summary modal",
      category: "URL",
      hint: "AI",
      run: async () => {
        const res = await resolveUrlItems(url, 1);
        if (!res || !res.items[0]) return;
        await appBus.runAiSummary(res.items[0]);
      },
    },
    {
      id: "url-visual-search",
      icon: "🔍",
      title: "Search in Visual Search Engine",
      subtitle: `Search for "${rawQuery.trim()}"`,
      category: "URL",
      hint: "Search",
      run: () => {
        appBus.switchView("search");
        const inp = document.getElementById("search-query-input") as HTMLInputElement | null;
        if (inp) inp.value = rawQuery.trim();
        document.getElementById("search-go-btn")?.click();
      },
    },
  ];
}

function getFilteredCommands(rawQuery: string): PaletteCommand[] {
  const staticCmds = buildStaticCommands();
  const url = detectUrl(rawQuery);
  const q = rawQuery.trim().toLowerCase();

  const matchingStatic = !q
    ? staticCmds
    : staticCmds.filter((c) => {
        const hay = `${c.title} ${c.subtitle} ${c.category} ${c.keywords ?? ""}`.toLowerCase();
        return q.split(/\s+/).every((tok) => hay.includes(tok));
      });

  if (url) {
    return [...buildUrlCommands(url, rawQuery), ...matchingStatic];
  }
  return matchingStatic;
}

function renderPaletteList() {
  const list = document.getElementById("palette-list");
  if (!list) return;
  const inp = document.getElementById("palette-input") as HTMLInputElement | null;
  currentCommands = getFilteredCommands(inp?.value ?? "");

  if (currentCommands.length === 0) {
    selectedIdx = 0;
    list.innerHTML = `<div class="palette-empty">No matching commands. Paste a YouTube URL or try "theme", "mini", "library", "transcripts", or "settings".</div>`;
    return;
  }

  if (selectedIdx >= currentCommands.length) selectedIdx = 0;
  if (selectedIdx < 0) selectedIdx = currentCommands.length - 1;

  list.innerHTML = currentCommands
    .map(
      (cmd, idx) => `
      <button class="palette-item ${idx === selectedIdx ? "active" : ""}" data-pidx="${idx}" type="button">
        <span class="palette-item-icon">${esc(cmd.icon)}</span>
        <span class="palette-item-main">
          <span class="palette-item-title">${esc(cmd.title)}</span>
          <span class="palette-item-sub">${esc(cmd.subtitle)}</span>
        </span>
        <span class="palette-item-badge">${esc(cmd.hint ?? cmd.category)}</span>
      </button>
    `
    )
    .join("");

  const activeEl = list.querySelector<HTMLElement>(".palette-item.active");
  activeEl?.scrollIntoView({ block: "nearest" });
}

function updateActiveSelection(nextIdx: number) {
  if (currentCommands.length === 0) return;
  selectedIdx = ((nextIdx % currentCommands.length) + currentCommands.length) % currentCommands.length;
  const list = document.getElementById("palette-list");
  if (!list) return;
  list.querySelectorAll<HTMLElement>(".palette-item").forEach((el, idx) => {
    el.classList.toggle("active", idx === selectedIdx);
  });
  list.querySelector<HTMLElement>(".palette-item.active")?.scrollIntoView({ block: "nearest" });
}

function executeCommand(idx: number) {
  const cmd = currentCommands[idx];
  if (!cmd) return;
  closePalette();
  void cmd.run();
}

export function renderPaletteShell(): string {
  return `
    <div id="palette-backdrop" class="backdrop palette-backdrop">
      <div class="modal palette-modal" role="dialog" aria-modal="true" aria-label="Command Palette">
        <div class="palette-search-row">
          <span class="palette-search-icon">⌘</span>
          <input id="palette-input" class="palette-input" style="min-width:0" type="text" autocomplete="off" spellcheck="false" placeholder="Type a command, view, theme, or paste a YouTube URL…" />
          <button id="palette-close-btn" class="btn btn-xs btn-ghost" style="flex-shrink:0" type="button">Esc</button>
        </div>
        <div id="palette-list" class="palette-list"></div>
        <div class="palette-footer" style="flex-wrap:wrap;gap:6px 12px">
          <span>↑↓ Navigate</span>
          <span>↵ Execute</span>
          <span>Esc Close</span>
          <span style="margin-inline-start:auto">Paste any YouTube URL for instant actions</span>
        </div>
      </div>
    </div>
  `;
}

export function openPalette(): void {
  if (state.miniMode) return;
  if (document.getElementById("wizard-backdrop")?.classList.contains("open")) return;
  const backdrop = document.getElementById("palette-backdrop");
  if (!backdrop) return;
  if (!backdrop.classList.contains("open")) {
    prevFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }
  const inp = document.getElementById("palette-input") as HTMLInputElement | null;
  if (inp) inp.value = "";
  selectedIdx = 0;
  renderPaletteList();
  backdrop.classList.add("open");
  inp?.focus();
}

export function closePalette(): void {
  const backdrop = document.getElementById("palette-backdrop");
  if (!backdrop) return;
  backdrop.classList.remove("open");
  if (prevFocus && typeof prevFocus.focus === "function" && document.contains(prevFocus)) {
    prevFocus.focus();
  }
  prevFocus = null;
}

export function bindPaletteEvents(): void {
  const backdrop = document.getElementById("palette-backdrop");
  const inp = document.getElementById("palette-input") as HTMLInputElement | null;
  const closeBtn = document.getElementById("palette-close-btn");
  const list = document.getElementById("palette-list");

  if (backdrop) {
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closePalette();
    };
  }
  if (closeBtn) {
    closeBtn.onclick = () => closePalette();
  }
  if (inp) {
    inp.oninput = () => {
      selectedIdx = 0;
      renderPaletteList();
    };
    inp.onkeydown = (e) => {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        updateActiveSelection(selectedIdx + 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        updateActiveSelection(selectedIdx - 1);
      } else if (e.key === "Enter") {
        e.preventDefault();
        executeCommand(selectedIdx);
      } else if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        closePalette();
      }
    };
  }
  if (list) {
    list.onclick = (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-pidx]");
      if (!btn?.dataset.pidx) return;
      executeCommand(Number(btn.dataset.pidx));
    };
  }
  document.addEventListener("keydown", (e) => {
    const bd = document.getElementById("palette-backdrop");
    if (!bd?.classList.contains("open")) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closePalette();
    }
  });
  // Ensure initial static rendering exists
  if (backdrop && list && !list.innerHTML) {
    renderPaletteList();
  }
}
