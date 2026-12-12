import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  DOWNLOAD_PRESETS,
  FILENAME_PRESETS,
  GEMINI_MODEL_PRESETS,
  THEME_LIST,
  UI_TEMPLATES,
  WINDOW_EFFECTS,
  applyThemeAndTemplate,
  applyWindowEffect,
} from "../themes";
import {
  $,
  appBus,
  ensureSettingsSynced,
  esc,
  fmtUsd,
  markSettingsDirty,
  refreshAiUsage,
  showToast,
  state,
  updateSaveSettingsButton,
  updateSidebarAiStatus,
} from "../state";
import type { AiUsageSummary, GeminiKeyTestResult } from "../types";

export function renderSettingsViewShell(): string {
  return `
    <div class="card settings-header">
      <div class="segmented seg-sm" id="settings-sub-nav">
        <button class="seg-btn active" data-stab="appearance">Themes &amp; Templates</button>
        <button class="seg-btn" data-stab="downloads">Downloads &amp; Naming</button>
        <button class="seg-btn" data-stab="network">Network &amp; Auth</button>
        <button class="seg-btn" data-stab="ai">AI &amp; Quota</button>
      </div>
      <button id="save-settings-btn" class="btn btn-primary" type="button">Save Settings</button>
    </div>
    <div id="settings-body" class="settings-scroll"></div>
  `;
}

export function updateAiUsageKpis() {
  const u = state.aiUsage;
  if (!u || !document.getElementById("ai-kpi-calls")) return;
  const s = state.settings;
  const st = u.stats;
  const reqCap =
    s.aiDailyRequestLimit > 0 ? `${st.todayRequests} / ${s.aiDailyRequestLimit}` : `${st.todayRequests} (∞)`;
  const tokCap =
    s.aiDailyTokenLimit > 0
      ? `${st.todayTotalTokens.toLocaleString()} / ${s.aiDailyTokenLimit.toLocaleString()}`
      : `${st.todayTotalTokens.toLocaleString()} (∞)`;
  $("ai-kpi-calls").textContent = reqCap;
  $("ai-kpi-calls-sub").textContent =
    u.cooldownRemainingSecs > 0
      ? `Cooldown active (${u.cooldownRemainingSecs}s)`
      : `${st.totalRequests.toLocaleString()} all-time`;
  $("ai-kpi-tokens").textContent = tokCap;
  $("ai-kpi-tokens-sub").textContent = `${st.todayInputTokens.toLocaleString()} in · ${st.todayOutputTokens.toLocaleString()} out · ${st.todayThoughtTokens.toLocaleString()} thought`;
  $("ai-kpi-cost").textContent = fmtUsd(st.todayEstimatedCostUsd);
  $("ai-kpi-cost-sub").textContent = `All-time est: ${fmtUsd(st.totalEstimatedCostUsd)}`;
  $("ai-kpi-cache").textContent = `${u.cachedEntries} saved`;
  $("ai-kpi-cache-sub").textContent = `${st.todayCacheHits} hits today · ${st.totalCacheHits} total (0 tok)`;
  const clearBtn = document.getElementById("ai-clear-cache-btn");
  if (clearBtn) clearBtn.textContent = `Clear AI Cache (${u.cachedEntries})`;
}

export function renderSettingsTab() {
  document.querySelectorAll<HTMLButtonElement>("#settings-sub-nav .seg-btn").forEach((b) =>
    b.classList.toggle("active", b.dataset.stab === state.settingsTab)
  );
  const s = state.settings;
  const host = $("settings-body");

  if (state.settingsTab === "appearance") {
    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">Color Theme <span style="color:var(--text-muted);font-weight:400;font-size:12px">(instant live preview)</span></div>
        <div class="theme-grid">
          ${THEME_LIST.map(
            (th) => `<button class="theme-card ${s.theme === th.id ? "selected" : ""}" data-pick-theme="${th.id}" type="button">
              <span class="swatch" style="background:${th.bg}"><span class="swatch-dot" style="background:${th.accent}"></span></span>
              <span>${th.label}</span>
            </button>`
          ).join("")}
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">UI Layout Template <span style="color:var(--text-muted);font-weight:400;font-size:12px">(instant live preview)</span></div>
        <div class="template-grid">
          ${UI_TEMPLATES.map(
            (tp) => `<button class="tpl-card ${s.uiTemplate === tp.id ? "selected" : ""}" data-pick-tpl="${tp.id}" type="button">
              <div class="tpl-title">${tp.label}</div>
              <div class="tpl-desc">${tp.description}</div>
            </button>`
          ).join("")}
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">Window Material (Windows 11 Mica / Glass) <span style="color:var(--text-muted);font-weight:400;font-size:12px">(instant live preview)</span></div>
        <div class="effect-grid">
          ${WINDOW_EFFECTS.map(
            (ef) => `<button class="effect-card ${(s.windowEffect || "none") === ef.id ? "selected" : ""}" data-pick-effect="${ef.id}" type="button">
              <div class="tpl-title">${esc(ef.label)}</div>
              <div class="tpl-desc">${esc(ef.description)}</div>
            </button>`
          ).join("")}
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">Language, Storage &amp; Defaults</div>
        <div class="field">
          <label>Default Download Folder</label>
          <div style="display:flex;gap:8px;min-width:0">
            <input id="set-dl-dir" class="input flex-1-min0" value="${esc(s.defaultDownloadDir)}" />
            <button id="browse-dl-dir" class="btn" type="button">Browse</button>
          </div>
        </div>
        <div class="form-grid-3">
          <div class="field">
            <label>Language</label>
            <select id="set-lang" class="select" style="min-width:0;width:100%">
              <option value="en" ${s.language === "en" ? "selected" : ""}>English (EN)</option>
              <option value="fr" ${s.language === "fr" ? "selected" : ""}>Français (FR)</option>
              <option value="ar" ${s.language === "ar" ? "selected" : ""}>العربية (AR)</option>
            </select>
          </div>
          <div class="field">
            <label>Default Preset</label>
            <select id="set-preset" class="select" style="min-width:0;width:100%">
              ${DOWNLOAD_PRESETS.map((p) => `<option value="${esc(p)}" ${s.defaultPreset === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Default Export Format</label>
            <select id="set-export" class="select" style="min-width:0;width:100%">
              ${["csv", "json", "txt", "md"].map((f) => `<option value="${f}" ${s.defaultExportFormat === f ? "selected" : ""}>.${f.toUpperCase()}</option>`).join("")}
            </select>
          </div>
        </div>
        <label class="check-row"><input id="set-include-titles" type="checkbox" ${s.includeTitlesOnExport ? "checked" : ""} /> Include titles in .txt exports</label>
        <label class="check-row"><input id="set-notify" type="checkbox" ${s.notifyOnComplete ? "checked" : ""} /> Notify when downloads finish</label>
      </div>

      <div class="card settings-section">
        <div class="section-title">Setup Wizard</div>
        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
          <div style="font-size:12px;color:var(--text-muted)">Configure your download folder, theme &amp; window material, default preset, and optional AI provider.</div>
          <button id="rerun-wizard-btn" class="btn btn-sm" type="button">Re-run Setup Wizard</button>
        </div>
      </div>
    `;

    host.querySelectorAll<HTMLButtonElement>("[data-pick-theme]").forEach((btn) => {
      btn.onclick = () => {
        state.settings.theme = btn.dataset.pickTheme!;
        markSettingsDirty();
        applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate, state.settings.windowEffect);
        host.querySelectorAll("[data-pick-theme]").forEach((b) => b.classList.toggle("selected", b === btn));
        void ensureSettingsSynced();
      };
    });
    host.querySelectorAll<HTMLButtonElement>("[data-pick-tpl]").forEach((btn) => {
      btn.onclick = () => {
        const tpl = btn.dataset.pickTpl!;
        state.settings.uiTemplate = tpl;
        markSettingsDirty();
        state.sidebarCollapsed = tpl === "focus";
        const sb = document.getElementById("sidebar");
        if (sb) {
          sb.classList.remove("force-open");
          sb.classList.toggle("collapsed", state.sidebarCollapsed);
        }
        const rbtn = document.getElementById("rail-toggle-btn");
        if (rbtn) rbtn.textContent = state.sidebarCollapsed ? "›" : "‹";
        applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate, state.settings.windowEffect);
        host.querySelectorAll("[data-pick-tpl]").forEach((b) => b.classList.toggle("selected", b === btn));
        void ensureSettingsSynced();
      };
    });
    host.querySelectorAll<HTMLButtonElement>("[data-pick-effect]").forEach((btn) => {
      btn.onclick = () => {
        const effectId = btn.dataset.pickEffect || "none";
        state.settings.windowEffect = effectId;
        markSettingsDirty();
        host.querySelectorAll("[data-pick-effect]").forEach((b) => b.classList.toggle("selected", b === btn));
        void applyWindowEffect(effectId, state.settings.theme);
        void ensureSettingsSynced();
      };
    });
    $("rerun-wizard-btn").onclick = () => {
      appBus.openOnboarding();
    };
    $("browse-dl-dir").onclick = async () => {
      const picked = await openDialog({
        directory: true,
        defaultPath: state.settings.defaultDownloadDir || undefined,
      });
      if (typeof picked === "string") {
        $<HTMLInputElement>("set-dl-dir").value = picked;
        state.settings.defaultDownloadDir = picked;
        markSettingsDirty();
      }
    };
    $("set-dl-dir").oninput = (e) => {
      state.settings.defaultDownloadDir = (e.target as HTMLInputElement).value.trim();
      markSettingsDirty();
    };
    $("set-lang").onchange = (e) => {
      state.settings.language = (e.target as HTMLSelectElement).value;
      markSettingsDirty();
      appBus.applyTranslations();
    };
    $("set-preset").onchange = (e) => {
      state.settings.defaultPreset = (e.target as HTMLSelectElement).value;
      state.preset = state.settings.defaultPreset;
      markSettingsDirty();
      const sel = document.getElementById("preset-select") as HTMLSelectElement | null;
      if (sel) sel.value = state.preset;
      const searchSel = document.getElementById("search-preset-select") as HTMLSelectElement | null;
      if (searchSel) searchSel.value = state.preset;
    };
    $("set-export").onchange = (e) => {
      state.settings.defaultExportFormat = (e.target as HTMLSelectElement).value;
      markSettingsDirty();
    };
    $("set-include-titles").onchange = (e) => {
      state.settings.includeTitlesOnExport = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-notify").onchange = (e) => {
      state.settings.notifyOnComplete = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
  } else if (state.settingsTab === "downloads") {
    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">Performance &amp; Speed Limit</div>
        <div class="form-grid-3">
          <div class="field">
            <label>Concurrent Downloads (1–4)</label>
            <select id="set-workers" class="select" style="min-width:0;width:100%">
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
            <select id="set-alang" class="select" style="min-width:0;width:100%">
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
            <select id="set-sb-mode" class="select" style="min-width:0;width:100%">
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
            <select id="set-fn-preset" class="select" style="min-width:0;width:100%">
              ${FILENAME_PRESETS.map((p) => `<option value="${esc(p.template)}" ${s.filenameTemplate === p.template ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
              <option value="__custom__" ${FILENAME_PRESETS.some((p) => p.template === s.filenameTemplate) ? "" : "selected"}>Custom template…</option>
            </select>
          </div>
          <div class="field">
            <label>Custom Filename Template</label>
            <input id="set-fn-tpl" class="input" value="${esc(s.filenameTemplate)}" />
          </div>
        </div>
        <div id="fn-preview" style="font-size:12px;color:var(--text-muted)"></div>
        <div class="dock-group">
          <button id="open-archive-btn" class="btn btn-sm" type="button">Open archive.txt</button>
          <button id="reset-archive-btn" class="btn btn-danger btn-sm" type="button">Reset Archive</button>
        </div>
      </div>
    `;

    const updateFnPreview = () => {
      const raw = $<HTMLInputElement>("set-fn-tpl").value;
      const rendered = raw
        .replaceAll("%(title)s", "Video Title")
        .replaceAll("%(id)s", "dQw4w9WgXcQ")
        .replaceAll("%(ext)s", "mp4")
        .replaceAll("%(channel)s", "Channel")
        .replaceAll("%(upload_date)s", "20261206")
        .replaceAll("%(playlist_index)02d", "01");
      $("fn-preview").textContent = `Preview: ${rendered}`;
    };
    updateFnPreview();
    $("set-fn-preset").onchange = (e) => {
      const v = (e.target as HTMLSelectElement).value;
      if (v === "__custom__") return;
      $<HTMLInputElement>("set-fn-tpl").value = v;
      state.settings.filenameTemplate = v;
      markSettingsDirty();
      updateFnPreview();
    };
    $("set-fn-tpl").oninput = (e) => {
      const v = (e.target as HTMLInputElement).value;
      state.settings.filenameTemplate = v;
      markSettingsDirty();
      const matched = FILENAME_PRESETS.find((p) => p.template === v);
      $<HTMLSelectElement>("set-fn-preset").value = matched ? matched.template : "__custom__";
      updateFnPreview();
    };
    $("set-workers").onchange = (e) => {
      state.settings.maxConcurrentDownloads = Number((e.target as HTMLSelectElement).value);
      markSettingsDirty();
    };
    $("set-frags").oninput = (e) => {
      state.settings.concurrentFragments = Math.max(1, Math.min(16, Number((e.target as HTMLInputElement).value) || 4));
      markSettingsDirty();
    };
    $("set-rate").oninput = (e) => {
      state.settings.rateLimit = (e.target as HTMLInputElement).value.trim();
      markSettingsDirty();
    };
    $("set-retries").oninput = (e) => {
      state.settings.retries = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
      markSettingsDirty();
    };
    $("set-alang").onchange = (e) => {
      state.settings.preferredAudioLang = (e.target as HTMLSelectElement).value;
      markSettingsDirty();
    };
    $("set-chapters").onchange = (e) => {
      state.settings.embedChapters = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-split").onchange = (e) => {
      state.settings.splitChapters = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-meta").onchange = (e) => {
      state.settings.embedMetadata = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-thumb").onchange = (e) => {
      state.settings.embedThumbnail = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-subs").onchange = (e) => {
      state.settings.embedSubtitles = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-archive").onchange = (e) => {
      state.settings.useDownloadArchive = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-sb-mode").onchange = (e) => {
      state.settings.sponsorblockMode = (e.target as HTMLSelectElement).value;
      markSettingsDirty();
    };
    $("set-sb-cats").oninput = (e) => {
      state.settings.sponsorblockCategories = (e.target as HTMLInputElement).value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      markSettingsDirty();
    };
    $("set-sub-langs").oninput = (e) => {
      state.settings.preferredSubLangs = (e.target as HTMLInputElement).value
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      markSettingsDirty();
    };
    $("open-archive-btn").onclick = () => invoke("open_archive_file");
    $("reset-archive-btn").onclick = async () => {
      await invoke("reset_archive_file");
      showToast("Download archive cleared", "info");
    };
  } else if (state.settingsTab === "network") {
    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">Authentication Cookies</div>
        <div style="font-size:12px;color:var(--text-muted)">Used for private, age-restricted, or members-only videos across Search, Fetch, Downloads, Transcripts, and Comments.</div>
        <div class="form-grid">
          <div class="field">
            <label>Cookie Source</label>
            <select id="set-cookie-src" class="select" style="min-width:0;width:100%">
              ${["none", "chrome", "firefox", "edge", "brave", "file"].map((c) => `<option value="${c}" ${s.cookieSource === c ? "selected" : ""}>${c}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>cookies.txt File Path</label>
            <div style="display:flex;gap:6px;min-width:0">
              <input id="set-cookie-file" class="input flex-1-min0" placeholder="Path to cookies.txt" value="${esc(s.cookieFilePath)}" />
              <button id="browse-cookie" class="btn" type="button">Choose</button>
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
    $("set-cookie-src").onchange = (e) => {
      state.settings.cookieSource = (e.target as HTMLSelectElement).value;
      markSettingsDirty();
    };
    $("set-cookie-file").oninput = (e) => {
      state.settings.cookieFilePath = (e.target as HTMLInputElement).value.trim();
      markSettingsDirty();
    };
    $("set-proxy").oninput = (e) => {
      state.settings.proxyUrl = (e.target as HTMLInputElement).value.trim();
      markSettingsDirty();
    };
    $("browse-cookie").onclick = async () => {
      const picked = await openDialog({ filters: [{ name: "Cookie files", extensions: ["txt"] }] });
      if (typeof picked === "string") {
        $<HTMLInputElement>("set-cookie-file").value = picked;
        state.settings.cookieFilePath = picked;
        markSettingsDirty();
      }
    };
  } else {
    const matchedPreset = GEMINI_MODEL_PRESETS.find((p) => p.id === s.geminiModel);
    const presetVal = matchedPreset ? matchedPreset.id : "custom";
    const costHint = matchedPreset
      ? matchedPreset.costHint
      : "Custom model ID — verify access with Test (0 tok).";
    const u = state.aiUsage;
    const st = u?.stats;
    const reqCap =
      s.aiDailyRequestLimit > 0 ? `${st?.todayRequests ?? 0} / ${s.aiDailyRequestLimit}` : `${st?.todayRequests ?? 0} (∞)`;
    const tokCap =
      s.aiDailyTokenLimit > 0
        ? `${(st?.todayTotalTokens ?? 0).toLocaleString()} / ${s.aiDailyTokenLimit.toLocaleString()}`
        : `${(st?.todayTotalTokens ?? 0).toLocaleString()} (∞)`;

    host.innerHTML = `
      <div class="card settings-section">
        <div class="section-title">Quota Protection &amp; Live Usage</div>
        <div class="ai-info-banner">
          <strong>Free-Tier Friendly &amp; Zero Background Calls:</strong> Gemini is only contacted when you explicitly request an uncached summary or AI Semantic search (and confirm, when enabled). Batched searches evaluate up to 250 videos + build Topic Chips in <strong>1 single call</strong>, and repeat queries hit your local disk cache at <strong>0 tokens</strong>.
        </div>
        <div class="kpi-grid">
          <div class="card kpi-card">
            <div class="kpi-label">Today's Gemini Calls</div>
            <div id="ai-kpi-calls" class="kpi-value" style="color:var(--info)">${esc(reqCap)}</div>
            <div id="ai-kpi-calls-sub" class="kpi-sub">${(u?.cooldownRemainingSecs ?? 0) > 0 ? `Cooldown active (${u!.cooldownRemainingSecs}s)` : `${(st?.totalRequests ?? 0).toLocaleString()} all-time`}</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Today's Tokens</div>
            <div id="ai-kpi-tokens" class="kpi-value">${esc(tokCap)}</div>
            <div id="ai-kpi-tokens-sub" class="kpi-sub">${(st?.todayInputTokens ?? 0).toLocaleString()} in · ${(st?.todayOutputTokens ?? 0).toLocaleString()} out · ${(st?.todayThoughtTokens ?? 0).toLocaleString()} thought</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Est. Spend (Paid Ref)</div>
            <div id="ai-kpi-cost" class="kpi-value" style="color:var(--success)">${fmtUsd(st?.todayEstimatedCostUsd ?? 0)}</div>
            <div id="ai-kpi-cost-sub" class="kpi-sub">All-time est: ${fmtUsd(st?.totalEstimatedCostUsd ?? 0)}</div>
          </div>
          <div class="card kpi-card">
            <div class="kpi-label">Local AI Cache</div>
            <div id="ai-kpi-cache" class="kpi-value" style="color:var(--accent)">${u?.cachedEntries ?? 0} saved</div>
            <div id="ai-kpi-cache-sub" class="kpi-sub">${st?.todayCacheHits ?? 0} hits today · ${st?.totalCacheHits ?? 0} total (0 tok)</div>
          </div>
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">AI Provider &amp; API Key</div>
        <div class="form-grid">
          <div class="field">
            <label>Active Provider</label>
            <select id="set-ai-prov" class="select" style="min-width:0;width:100%">
              <option value="none" ${s.aiProvider === "none" ? "selected" : ""}>Disabled (none)</option>
              <option value="gemini" ${s.aiProvider === "gemini" ? "selected" : ""}>Google Gemini API</option>
              <option value="ollama" ${s.aiProvider === "ollama" ? "selected" : ""}>Ollama (100% Local · Free)</option>
            </select>
          </div>
          <div class="field">
            <label>Gemini Model Preset</label>
            <select id="set-gem-preset" class="select" style="min-width:0;width:100%">
              ${GEMINI_MODEL_PRESETS.map((p) => `<option value="${esc(p.id)}" ${presetVal === p.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
              <option value="custom" ${presetVal === "custom" ? "selected" : ""}>Custom model ID…</option>
            </select>
          </div>
        </div>

        <div class="form-grid">
          <div class="field">
            <label>Gemini API Key</label>
            <div style="display:flex;gap:6px;min-width:0">
              <input id="set-gem-key" class="input flex-1-min0" type="${state.gemKeyVisible ? "text" : "password"}" placeholder="Paste AIza… API key" value="${esc(s.geminiApiKey)}" />
              <button id="toggle-gem-key-btn" class="btn btn-sm" type="button">${state.gemKeyVisible ? "Hide" : "Show"}</button>
              <button id="test-gem-key-btn" class="btn btn-sm" type="button" title="Validate key via metadata GET (0 tokens billed)">Test (0 tok)</button>
            </div>
          </div>
          <div class="field">
            <label>Gemini Model ID</label>
            <input id="set-gem-model" class="input" value="${esc(s.geminiModel)}" />
          </div>
        </div>
        <div id="gem-model-hint" style="font-size:11.5px;color:var(--text-muted)">${esc(costHint)}</div>
        <div id="gem-key-test-msg" class="ai-test-msg" style="display:none"></div>

        <div class="form-grid">
          <div class="field">
            <label>Ollama Server URL (100% Local)</label>
            <input id="set-oll-url" class="input" value="${esc(s.ollamaUrl)}" />
          </div>
          <div class="field">
            <label>Ollama Model</label>
            <input id="set-oll-model" class="input" value="${esc(s.ollamaModel)}" />
          </div>
        </div>
      </div>

      <div class="card settings-section">
        <div class="section-title">Cost &amp; Quota Guardrails</div>
        <div class="form-grid-3">
          <div class="field">
            <label>Thinking Depth (saves hidden tokens)</label>
            <select id="set-ai-thinking" class="select" style="min-width:0;width:100%">
              <option value="minimal" ${s.aiThinkingLevel === "minimal" ? "selected" : ""}>minimal (Recommended · Lowest cost)</option>
              <option value="low" ${s.aiThinkingLevel === "low" ? "selected" : ""}>low (Light reasoning)</option>
              <option value="medium" ${s.aiThinkingLevel === "medium" ? "selected" : ""}>medium (More reasoning tokens)</option>
            </select>
          </div>
          <div class="field">
            <label>Max Output Tokens</label>
            <select id="set-ai-max-out" class="select" style="min-width:0;width:100%">
              ${[512, 1024, 2048, 4096]
                .map((n) => `<option value="${n}" ${s.aiMaxOutputTokens === n ? "selected" : ""}>${n}${n === 1024 ? " (Recommended)" : ""}</option>`)
                .join("")}
            </select>
          </div>
          <div class="field">
            <label>Max Transcript Budget</label>
            <select id="set-ai-max-chars" class="select" style="min-width:0;width:100%">
              ${[
                { chars: 12000, label: "12,000 chars (~3k tok · Ultra-light)" },
                { chars: 24000, label: "24,000 chars (~6k tok · Recommended)" },
                { chars: 48000, label: "48,000 chars (~12k tok · Long videos)" },
                { chars: 100000, label: "100,000 chars (~25k tok · Deep podcasts)" },
              ]
                .map((opt) => `<option value="${opt.chars}" ${s.aiMaxTranscriptChars === opt.chars ? "selected" : ""}>${opt.label}</option>`)
                .join("")}
            </select>
          </div>
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Daily Gemini Request Cap (0 = unlimited)</label>
            <input id="set-ai-req-cap" class="input" type="number" min="0" max="10000" value="${s.aiDailyRequestLimit}" />
          </div>
          <div class="field">
            <label>Daily Gemini Token Cap (0 = unlimited)</label>
            <input id="set-ai-tok-cap" class="input" type="number" min="0" max="50000000" step="10000" value="${s.aiDailyTokenLimit}" />
          </div>
        </div>
        <label class="check-row"><input id="set-ai-cache" type="checkbox" ${s.aiEnableCache ? "checked" : ""} /> Cache summaries, AI searches &amp; themes locally on disk (0 tokens on repeat views)</label>
        <label class="check-row"><input id="set-ai-confirm" type="checkbox" ${s.aiConfirmBeforeSend ? "checked" : ""} /> Show token &amp; cost preview and ask confirmation before calling Gemini</label>
        <div class="dock-group">
          <button id="ai-clear-cache-btn" class="btn btn-sm" type="button">Clear AI Cache (${u?.cachedEntries ?? 0})</button>
          <button id="ai-reset-usage-btn" class="btn btn-danger btn-sm" type="button">Reset Today's Usage Counter</button>
        </div>
      </div>
    `;

    $("set-ai-prov").onchange = (e) => {
      state.settings.aiProvider = (e.target as HTMLSelectElement).value;
      markSettingsDirty();
      updateSidebarAiStatus();
    };
    $("set-gem-key").oninput = (e) => {
      state.settings.geminiApiKey = (e.target as HTMLInputElement).value.trim();
      markSettingsDirty();
      updateSidebarAiStatus();
    };
    $("toggle-gem-key-btn").onclick = () => {
      state.gemKeyVisible = !state.gemKeyVisible;
      const inp = $<HTMLInputElement>("set-gem-key");
      inp.type = state.gemKeyVisible ? "text" : "password";
      $("toggle-gem-key-btn").textContent = state.gemKeyVisible ? "Hide" : "Show";
    };
    $("set-gem-preset").onchange = (e) => {
      const val = (e.target as HTMLSelectElement).value;
      if (val !== "custom") {
        state.settings.geminiModel = val;
        markSettingsDirty();
        $<HTMLInputElement>("set-gem-model").value = val;
        const found = GEMINI_MODEL_PRESETS.find((p) => p.id === val);
        $("gem-model-hint").textContent = found ? found.costHint : "";
        updateSidebarAiStatus();
      }
    };
    $("set-gem-model").oninput = (e) => {
      const val = (e.target as HTMLInputElement).value.trim() || "gemini-3.5-flash-lite";
      state.settings.geminiModel = val;
      markSettingsDirty();
      const found = GEMINI_MODEL_PRESETS.find((p) => p.id === val);
      $<HTMLSelectElement>("set-gem-preset").value = found ? found.id : "custom";
      $("gem-model-hint").textContent = found
        ? found.costHint
        : "Custom model ID — verify access with Test (0 tok).";
      updateSidebarAiStatus();
    };
    $("set-oll-url").oninput = (e) => {
      state.settings.ollamaUrl = (e.target as HTMLInputElement).value.trim() || "http://localhost:11434";
      markSettingsDirty();
    };
    $("set-oll-model").oninput = (e) => {
      state.settings.ollamaModel = (e.target as HTMLInputElement).value.trim() || "llama3.2";
      markSettingsDirty();
      updateSidebarAiStatus();
    };
    $("set-ai-thinking").onchange = (e) => {
      state.settings.aiThinkingLevel = (e.target as HTMLSelectElement).value;
      markSettingsDirty();
    };
    $("set-ai-max-out").onchange = (e) => {
      state.settings.aiMaxOutputTokens = Number((e.target as HTMLSelectElement).value) || 1024;
      markSettingsDirty();
    };
    $("set-ai-max-chars").onchange = (e) => {
      state.settings.aiMaxTranscriptChars = Number((e.target as HTMLSelectElement).value) || 24000;
      markSettingsDirty();
    };
    $("set-ai-req-cap").oninput = (e) => {
      state.settings.aiDailyRequestLimit = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
      markSettingsDirty();
      updateAiUsageKpis();
      updateSidebarAiStatus();
    };
    $("set-ai-tok-cap").oninput = (e) => {
      state.settings.aiDailyTokenLimit = Math.max(0, Number((e.target as HTMLInputElement).value) || 0);
      markSettingsDirty();
      updateAiUsageKpis();
    };
    $("set-ai-cache").onchange = (e) => {
      state.settings.aiEnableCache = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };
    $("set-ai-confirm").onchange = (e) => {
      state.settings.aiConfirmBeforeSend = (e.target as HTMLInputElement).checked;
      markSettingsDirty();
    };

    $("test-gem-key-btn").onclick = async () => {
      const btn = $<HTMLButtonElement>("test-gem-key-btn");
      const msgEl = $("gem-key-test-msg");
      btn.disabled = true;
      msgEl.style.display = "block";
      msgEl.className = "ai-test-msg";
      msgEl.textContent = "Checking API key via metadata endpoint (0 tokens)…";
      try {
        const res = await invoke<GeminiKeyTestResult>("test_gemini_key", {
          apiKey: state.settings.geminiApiKey,
          model: state.settings.geminiModel,
        });
        msgEl.className = `ai-test-msg ${res.valid ? (res.modelAvailable ? "ok" : "warn") : "err"}`;
        msgEl.textContent = res.message;
        showToast(res.message, res.valid ? (res.modelAvailable ? "success" : "warning") : "error");
      } catch (err) {
        msgEl.className = "ai-test-msg err";
        msgEl.textContent = String(err);
        showToast(String(err), "error");
      } finally {
        btn.disabled = false;
      }
    };

    $("ai-clear-cache-btn").onclick = async () => {
      try {
        const n = await invoke<number>("clear_ai_cache");
        showToast(`Cleared ${n} cached AI entry(ies)`, "info");
        await refreshAiUsage(true);
      } catch (err) {
        showToast(String(err), "error");
      }
    };

    $("ai-reset-usage-btn").onclick = async () => {
      try {
        state.aiUsage = await invoke<AiUsageSummary>("reset_ai_usage_today");
        updateAiUsageKpis();
        updateSidebarAiStatus();
        showToast("Today's AI usage counters and cooldown reset", "info");
      } catch (err) {
        showToast(String(err), "error");
      }
    };

    void refreshAiUsage(true);
  }
}

export function bindSettingsEvents() {
  $("settings-sub-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-stab]");
    if (!btn?.dataset.stab) return;
    state.settingsTab = btn.dataset.stab as typeof state.settingsTab;
    document.querySelectorAll<HTMLButtonElement>("#settings-sub-nav .seg-btn").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderSettingsTab();
  };
  $("save-settings-btn").onclick = async () => {
    try {
      await invoke("save_settings", { settings: state.settings });
      state.settingsDirty = false;
      updateSaveSettingsButton();
      applyThemeAndTemplate(state.settings.theme, state.settings.uiTemplate, state.settings.windowEffect);
      appBus.applyTranslations();
      updateSidebarAiStatus();
      showToast("Settings saved", "success");
    } catch (err) {
      showToast(String(err), "error");
    }
  };
}
