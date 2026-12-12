import { invoke } from "@tauri-apps/api/core";

export interface ThemeMeta {
  id: string;
  label: string;
  accent: string;
  bg: string;
  surface: string;
  mode: "dark" | "light" | "system";
}

export const THEME_LIST: ThemeMeta[] = [
  { id: "obsidian", label: "Obsidian Red", accent: "#e53935", bg: "#0b0d12", surface: "#141821", mode: "dark" },
  { id: "midnight", label: "Midnight Blue", accent: "#3b82f6", bg: "#090d16", surface: "#111827", mode: "dark" },
  { id: "emerald", label: "Emerald Dark", accent: "#10b981", bg: "#09100e", surface: "#111b18", mode: "dark" },
  { id: "violet", label: "Violet Studio", accent: "#8b5cf6", bg: "#0d0b14", surface: "#161322", mode: "dark" },
  { id: "amber", label: "Amber Carbon", accent: "#f59e0b", bg: "#0e0d0b", surface: "#181614", mode: "dark" },
  { id: "light", label: "Daylight Red", accent: "#d32f2f", bg: "#f3f5f9", surface: "#ffffff", mode: "light" },
  { id: "frost", label: "Nordic Frost", accent: "#2563eb", bg: "#eef2f7", surface: "#ffffff", mode: "light" },
  { id: "system", label: "System Auto", accent: "#38bdf8", bg: "#141821", surface: "#e2e8f0", mode: "system" },
];

export interface UiTemplateMeta {
  id: "standard" | "compact" | "focus";
  label: string;
  description: string;
}

export const UI_TEMPLATES: UiTemplateMeta[] = [
  {
    id: "standard",
    label: "Standard Studio",
    description: "Balanced video table, rich right-side inspector with thumbnail & quick actions.",
  },
  {
    id: "compact",
    label: "Compact / Dense",
    description: "Tighter rows and slimmer inspector — fits ~40% more videos on screen.",
  },
  {
    id: "focus",
    label: "Focus / Wide Table",
    description: "Full-width video list without the sidebar for maximum readability & speed.",
  },
];

export const DOWNLOAD_PRESETS = [
  "1080p MP4",
  "Best Available (4K)",
  "720p MP4",
  "Compact 480p",
  "MP3 320k",
  "M4A (AAC)",
  "Opus",
  "FLAC (Lossless)",
  "Clip to GIF",
];

export const FILENAME_PRESETS: Array<{ label: string; template: string }> = [
  { label: "Title [ID] (Default)", template: "%(title)s [%(id)s].%(ext)s" },
  { label: "Clean Title", template: "%(title)s.%(ext)s" },
  { label: "Date - Title [ID]", template: "%(upload_date)s - %(title)s [%(id)s].%(ext)s" },
  { label: "Channel - Title [ID]", template: "%(channel)s - %(title)s [%(id)s].%(ext)s" },
  { label: "Playlist # - Title", template: "%(playlist_index)02d - %(title)s [%(id)s].%(ext)s" },
];

export const AI_STYLES = [
  { id: "bullets", label: "Executive Bullets" },
  { id: "study", label: "Detailed Study Notes" },
  { id: "actions", label: "Action Items & Tools" },
  { id: "fr", label: "Résumé en Français" },
  { id: "ar", label: "ملخص بالعربية" },
];

export const GEMINI_MODEL_PRESETS: Array<{ id: string; label: string; costHint: string }> = [
  {
    id: "gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash-Lite (Recommended · Lowest Cost)",
    costHint: "~$0.30 / 1M input · ~$2.50 / 1M output · High free-tier RPD & minimal thinking",
  },
  {
    id: "gemini-3.1-flash-lite",
    label: "Gemini 3.1 Flash-Lite (Ultra Budget)",
    costHint: "~$0.25 / 1M input · ~$1.50 / 1M output · Ultra-cheap lightweight summaries",
  },
  {
    id: "gemini-3.8-flash",
    label: "Gemini 3.8 Flash (Balanced Quality)",
    costHint: "~$0.75 / 1M input · ~$3.75 / 1M output · Stronger synthesis for dense videos",
  },
];

export interface WindowEffectMeta {
  id: "none" | "mica" | "acrylic" | "tabbed";
  label: string;
  description: string;
}

export const WINDOW_EFFECTS: WindowEffectMeta[] = [
  {
    id: "none",
    label: "Solid Theme (Default)",
    description: "Opaque theme surface colors — crisp and consistent on all Windows versions.",
  },
  {
    id: "mica",
    label: "Windows 11 Mica",
    description: "Subtle desktop wallpaper tinting with translucent glass cards (Windows 11).",
  },
  {
    id: "acrylic",
    label: "Acrylic Glass",
    description: "Frosted translucent blur over windows behind the app.",
  },
  {
    id: "tabbed",
    label: "Windows 11 Tabbed",
    description: "Rich Windows 11 tabbed Mica backdrop for high-contrast depth.",
  },
];

export interface WindowAppearanceResult {
  themeMode: "dark" | "light" | string;
  effect: WindowEffectMeta["id"] | string;
}

const VALID_THEME_IDS = new Set(THEME_LIST.map((t) => t.id));
let currentTheme = "obsidian";
let currentWindowEffect: WindowEffectMeta["id"] = "none";
let appearanceSeq = 0;

export function isLightTheme(effectiveTheme: string): boolean {
  return effectiveTheme === "light" || effectiveTheme === "frost";
}

export function resolveEffectiveTheme(theme: string): string {
  let effective = theme || "obsidian";
  if (effective === "dark") effective = "obsidian";
  if (effective === "system") {
    effective = window.matchMedia("(prefers-color-scheme: dark)").matches ? "obsidian" : "light";
  }
  return VALID_THEME_IDS.has(effective) ? effective : "obsidian";
}

function normalizeWindowEffect(effect?: string): WindowEffectMeta["id"] {
  return effect === "mica" || effect === "acrylic" || effect === "tabbed" ? effect : "none";
}

async function syncNativeAppearance(theme: string, effect: WindowEffectMeta["id"]): Promise<void> {
  const seq = ++appearanceSeq;
  const effective = resolveEffectiveTheme(theme);
  const themeMode = theme === "system" ? "system" : isLightTheme(effective) ? "light" : "dark";
  try {
    const res = await invoke<WindowAppearanceResult | string>("set_window_appearance", {
      themeMode,
      effect,
    });
    if (seq !== appearanceSeq) return;
    const resolvedMode = typeof res === "string" ? res : res?.themeMode;
    const appliedEffect = typeof res === "string" ? effect : normalizeWindowEffect(res?.effect);
    if (theme === "system") {
      document.documentElement.setAttribute(
        "data-theme",
        resolvedMode === "light" ? "light" : "obsidian"
      );
    }
    currentWindowEffect = appliedEffect;
    document.documentElement.setAttribute("data-effect", appliedEffect);
  } catch {
    if (seq !== appearanceSeq) return;
    currentWindowEffect = "none";
    document.documentElement.setAttribute("data-effect", "none");
  }
}

export async function applyWindowEffect(effect: string, theme?: string): Promise<void> {
  const normalized = normalizeWindowEffect(effect);
  currentWindowEffect = normalized;
  if (theme !== undefined) {
    currentTheme = theme || "obsidian";
  }
  document.documentElement.setAttribute("data-effect", normalized);
  await syncNativeAppearance(currentTheme, normalized);
}

export async function applyAppearance(
  theme: string,
  template: string,
  windowEffect?: string
): Promise<void> {
  const normalizedTheme = theme || "obsidian";
  const effective = resolveEffectiveTheme(normalizedTheme);
  document.documentElement.setAttribute("data-theme", effective);
  document.documentElement.setAttribute("data-template", template || "standard");
  currentTheme = normalizedTheme;
  if (windowEffect !== undefined) {
    currentWindowEffect = normalizeWindowEffect(windowEffect);
  }
  document.documentElement.setAttribute("data-effect", currentWindowEffect);
  await syncNativeAppearance(currentTheme, currentWindowEffect);
}

export function applyThemeAndTemplate(theme: string, template: string, windowEffect?: string) {
  void applyAppearance(theme, template, windowEffect);
}
