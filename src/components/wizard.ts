import { invoke } from "@tauri-apps/api/core";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import {
  appBus,
  esc,
  showToast,
  state,
  updateSaveSettingsButton,
  updateSidebarAiStatus,
} from "../state";
import {
  DOWNLOAD_PRESETS,
  GEMINI_MODEL_PRESETS,
  THEME_LIST,
  UI_TEMPLATES,
  WINDOW_EFFECTS,
  applyAppearance,
  applyThemeAndTemplate,
  applyWindowEffect,
} from "../themes";
import type { GeminiKeyTestResult } from "../types";

interface WizardDraft {
  defaultDownloadDir: string;
  theme: string;
  uiTemplate: string;
  windowEffect: string;
  defaultPreset: string;
  language: string;
  aiProvider: string;
  geminiApiKey: string;
  geminiModel: string;
  ollamaUrl: string;
  ollamaModel: string;
}

let step = 1;
let draft: WizardDraft | null = null;
let origLanguage = "en";
let wizGemKeyVisible = false;
let wizKeyTesting = false;
let wizKeyTestResult: { cls: "ok" | "warn" | "err"; text: string } | null = null;

function revertPreview(): void {
  state.settings.language = origLanguage;
  void applyAppearance(
    state.settings.theme,
    state.settings.uiTemplate,
    state.settings.windowEffect || "none"
  );
  appBus.applyTranslations();
}

export function renderWizardShell(): string {
  return `
    <div id="wizard-backdrop" class="backdrop wizard-backdrop">
      <div class="modal wizard-modal" role="dialog" aria-modal="true" aria-label="Setup Wizard">
        <div class="modal-header">
          <div style="min-width:0">
            <div class="modal-title">Welcome to YouTube Swiss Knife</div>
            <div id="wiz-subtitle" style="font-size:11.5px;color:var(--text-muted);margin-top:2px">Quick 4-step setup — customize anytime in Settings</div>
          </div>
          <button id="wiz-close-btn" class="btn btn-sm" style="flex-shrink:0" type="button" title="Close">✕</button>
        </div>
        <div class="wiz-steps-bar" id="wiz-steps-bar"></div>
        <div id="wiz-body" class="modal-body wiz-body"></div>
        <div class="wiz-footer" style="flex-wrap:wrap">
          <button id="wiz-skip-btn" class="btn btn-ghost btn-sm" type="button">Skip Setup</button>
          <div class="dock-group" style="flex-shrink:0">
            <button id="wiz-back-btn" class="btn btn-sm" type="button">Back</button>
            <button id="wiz-next-btn" class="btn btn-primary btn-sm" type="button">Next</button>
            <button id="wiz-finish-btn" class="btn btn-primary btn-sm" type="button" style="display:none">Finish &amp; Save</button>
          </div>
        </div>
      </div>
    </div>
  `;
}

function renderStepsBar() {
  const bar = document.getElementById("wiz-steps-bar");
  if (!bar) return;
  const labels = [
    { n: 1, label: "1. Download Folder" },
    { n: 2, label: "2. Theme & Effects" },
    { n: 3, label: "3. Quality & Language" },
    { n: 4, label: "4. Optional AI" },
  ];
  bar.innerHTML = `
    <div class="wiz-step-pills">
      ${labels
        .map(
          (l) => `<button class="wiz-step-pill ${step === l.n ? "active" : step > l.n ? "done" : ""}" data-wiz-step="${l.n}" type="button">${esc(l.label)}</button>`
        )
        .join("")}
    </div>
    <span class="wiz-step-counter">${step} / 4</span>
  `;
}

function renderWizardStep() {
  if (!draft) return;
  const d = draft;
  renderStepsBar();

  const backBtn = document.getElementById("wiz-back-btn") as HTMLButtonElement | null;
  const nextBtn = document.getElementById("wiz-next-btn") as HTMLButtonElement | null;
  const finishBtn = document.getElementById("wiz-finish-btn") as HTMLButtonElement | null;
  if (backBtn) backBtn.disabled = step <= 1;
  if (nextBtn) nextBtn.style.display = step < 4 ? "inline-flex" : "none";
  if (finishBtn) finishBtn.style.display = step === 4 ? "inline-flex" : "none";

  const body = document.getElementById("wiz-body");
  if (!body) return;

  if (step === 1) {
    body.innerHTML = `
      <div class="wiz-section">
        <div class="section-title">Choose Your Default Download Folder</div>
        <div style="font-size:12.5px;color:var(--text-muted);line-height:1.45">
          Downloaded videos, audio tracks, and clips will be saved here by default.
        </div>
        <div class="field">
          <label>Download Folder Path</label>
          <div style="display:flex;gap:8px;align-items:center;min-width:0">
            <input id="wiz-dl-dir" class="input" style="flex:1;min-width:0" placeholder="Default Downloads directory" value="${esc(d.defaultDownloadDir)}" />
            <button id="wiz-browse-dir" class="btn" style="flex-shrink:0" type="button">Browse…</button>
          </div>
        </div>
        <div class="ai-info-banner" id="wiz-dir-hint" style="overflow-wrap:anywhere">
          Current destination: <strong>${esc(d.defaultDownloadDir || "System / App Default Downloads folder")}</strong>
        </div>
      </div>
    `;
    const inp = document.getElementById("wiz-dl-dir") as HTMLInputElement | null;
    const hint = document.getElementById("wiz-dir-hint");
    if (inp) {
      inp.oninput = () => {
        d.defaultDownloadDir = inp.value.trim();
        if (hint) {
          hint.innerHTML = `Current destination: <strong>${esc(d.defaultDownloadDir || "System / App Default Downloads folder")}</strong>`;
        }
      };
    }
    const browseBtn = document.getElementById("wiz-browse-dir");
    if (browseBtn) {
      browseBtn.onclick = async () => {
        const picked = await openDialog({
          directory: true,
          defaultPath: d.defaultDownloadDir || undefined,
        });
        if (typeof picked === "string") {
          d.defaultDownloadDir = picked;
          if (inp) inp.value = picked;
          if (hint) {
            hint.innerHTML = `Current destination: <strong>${esc(picked)}</strong>`;
          }
        }
      };
    }
  } else if (step === 2) {
    body.innerHTML = `
      <div class="wiz-section">
        <div class="section-title">Color Theme <span style="color:var(--text-muted);font-weight:400;font-size:12px">(live preview)</span></div>
        <div class="theme-grid">
          ${THEME_LIST.map(
            (th) => `<button class="theme-card ${d.theme === th.id ? "selected" : ""}" data-wiz-theme="${th.id}" type="button">
              <span class="swatch" style="background:${th.bg}"><span class="swatch-dot" style="background:${th.accent}"></span></span>
              <span>${esc(th.label)}</span>
            </button>`
          ).join("")}
        </div>
      </div>

      <div class="wiz-section">
        <div class="section-title">Window Background Effect <span style="color:var(--text-muted);font-weight:400;font-size:12px">(Windows 11 Mica / Glass preview)</span></div>
        <div class="wiz-effect-grid">
          ${WINDOW_EFFECTS.map(
            (ef) => `<button class="tpl-card ${d.windowEffect === ef.id ? "selected" : ""}" data-wiz-effect="${ef.id}" type="button">
              <div class="tpl-title">${esc(ef.label)}</div>
              <div class="tpl-desc">${esc(ef.description)}</div>
            </button>`
          ).join("")}
        </div>
      </div>

      <div class="wiz-section">
        <div class="section-title">UI Layout Template</div>
        <div class="template-grid">
          ${UI_TEMPLATES.map(
            (tp) => `<button class="tpl-card ${d.uiTemplate === tp.id ? "selected" : ""}" data-wiz-tpl="${tp.id}" type="button">
              <div class="tpl-title">${esc(tp.label)}</div>
              <div class="tpl-desc">${esc(tp.description)}</div>
            </button>`
          ).join("")}
        </div>
      </div>
    `;

    body.querySelectorAll<HTMLButtonElement>("[data-wiz-theme]").forEach((btn) => {
      btn.onclick = () => {
        d.theme = btn.dataset.wizTheme!;
        applyThemeAndTemplate(d.theme, d.uiTemplate, d.windowEffect);
        body.querySelectorAll("[data-wiz-theme]").forEach((b) => b.classList.toggle("selected", b === btn));
      };
    });
    body.querySelectorAll<HTMLButtonElement>("[data-wiz-effect]").forEach((btn) => {
      btn.onclick = () => {
        d.windowEffect = btn.dataset.wizEffect!;
        void applyWindowEffect(d.windowEffect, d.theme);
        body.querySelectorAll("[data-wiz-effect]").forEach((b) => b.classList.toggle("selected", b === btn));
      };
    });
    body.querySelectorAll<HTMLButtonElement>("[data-wiz-tpl]").forEach((btn) => {
      btn.onclick = () => {
        d.uiTemplate = btn.dataset.wizTpl!;
        applyThemeAndTemplate(d.theme, d.uiTemplate, d.windowEffect);
        body.querySelectorAll("[data-wiz-tpl]").forEach((b) => b.classList.toggle("selected", b === btn));
      };
    });
  } else if (step === 3) {
    body.innerHTML = `
      <div class="wiz-section">
        <div class="section-title">Default Quality Preset &amp; Interface Language</div>
        <div style="font-size:12.5px;color:var(--text-muted);line-height:1.45">
          Pick your go-to download format and preferred UI language (updates immediately to preview).
        </div>
        <div class="form-grid">
          <div class="field">
            <label>Default Download Preset</label>
            <select id="wiz-preset" class="select" style="min-width:0;width:100%">
              ${DOWNLOAD_PRESETS.map((p) => `<option value="${esc(p)}" ${d.defaultPreset === p ? "selected" : ""}>${esc(p)}</option>`).join("")}
            </select>
          </div>
          <div class="field">
            <label>Interface Language</label>
            <select id="wiz-lang" class="select" style="min-width:0;width:100%">
              <option value="en" ${d.language === "en" ? "selected" : ""}>English (EN)</option>
              <option value="fr" ${d.language === "fr" ? "selected" : ""}>Français (FR)</option>
              <option value="ar" ${d.language === "ar" ? "selected" : ""}>العربية (AR)</option>
            </select>
          </div>
        </div>
      </div>
    `;
    const presetSel = document.getElementById("wiz-preset") as HTMLSelectElement | null;
    const langSel = document.getElementById("wiz-lang") as HTMLSelectElement | null;
    if (presetSel) {
      presetSel.onchange = () => {
        d.defaultPreset = presetSel.value;
      };
    }
    if (langSel) {
      langSel.onchange = () => {
        d.language = langSel.value;
        state.settings.language = d.language;
        appBus.applyTranslations();
      };
    }
  } else {
    const matchedPreset = GEMINI_MODEL_PRESETS.find((p) => p.id === d.geminiModel);
    const presetVal = matchedPreset ? matchedPreset.id : "custom";
    body.innerHTML = `
      <div class="wiz-section">
        <div class="section-title">Optional AI Setup (Summaries &amp; Semantic Search)</div>
        <div class="wiz-provider-grid">
          <button class="tpl-card ${d.aiProvider === "none" ? "selected" : ""}" data-wiz-prov="none" type="button">
            <div class="tpl-title">Disabled (0 Keys Needed)</div>
            <div class="tpl-desc">Local transcript search &amp; Fast Local search still work with zero tokens.</div>
          </button>
          <button class="tpl-card ${d.aiProvider === "gemini" ? "selected" : ""}" data-wiz-prov="gemini" type="button">
            <div class="tpl-title">Google Gemini API</div>
            <div class="tpl-desc">Free-tier friendly semantic ranking &amp; video summaries with quota guardrails.</div>
          </button>
          <button class="tpl-card ${d.aiProvider === "ollama" ? "selected" : ""}" data-wiz-prov="ollama" type="button">
            <div class="tpl-title">Ollama (100% Local)</div>
            <div class="tpl-desc">Run private local models on your machine with zero cloud calls.</div>
          </button>
        </div>

        ${
          d.aiProvider === "gemini"
            ? `
          <div class="form-grid" style="margin-top:4px">
            <div class="field">
              <label>Gemini API Key</label>
              <div style="display:flex;gap:6px;align-items:center;min-width:0">
                <input id="wiz-gem-key" class="input" style="flex:1;min-width:0" type="${wizGemKeyVisible ? "text" : "password"}" placeholder="Paste AIza… API key" value="${esc(d.geminiApiKey)}" />
                <button id="wiz-toggle-gem-key" class="btn btn-sm" style="flex-shrink:0" type="button">${wizGemKeyVisible ? "Hide" : "Show"}</button>
                <button id="wiz-test-gem-key" class="btn btn-sm" style="flex-shrink:0" type="button" ${wizKeyTesting ? "disabled" : ""}>Test (0 tok)</button>
              </div>
            </div>
            <div class="field">
              <label>Gemini Model</label>
              <select id="wiz-gem-model" class="select" style="min-width:0;width:100%">
                ${GEMINI_MODEL_PRESETS.map((p) => `<option value="${esc(p.id)}" ${presetVal === p.id ? "selected" : ""}>${esc(p.label)}</option>`).join("")}
                ${presetVal === "custom" ? `<option value="${esc(d.geminiModel)}" selected>${esc(d.geminiModel)}</option>` : ""}
              </select>
            </div>
          </div>
          <div id="wiz-gem-test-msg" class="ai-test-msg ${wizKeyTestResult ? wizKeyTestResult.cls : ""}" style="display:${wizKeyTestResult ? "block" : "none"}">${wizKeyTestResult ? esc(wizKeyTestResult.text) : ""}</div>
        `
            : d.aiProvider === "ollama"
              ? `
          <div class="form-grid" style="margin-top:4px">
            <div class="field">
              <label>Ollama Server URL</label>
              <input id="wiz-oll-url" class="input" value="${esc(d.ollamaUrl)}" />
            </div>
            <div class="field">
              <label>Ollama Model</label>
              <input id="wiz-oll-model" class="input" value="${esc(d.ollamaModel)}" />
            </div>
          </div>
        `
              : `
          <div class="ai-info-banner">
            <strong>All set with 0 API keys:</strong> Search inside Transcripts, Fast Local search, Library, Explorer, and Downloads all work offline/locally with zero tokens. You can add Gemini or Ollama later in Settings.
          </div>
        `
        }
      </div>
    `;

    body.querySelectorAll<HTMLButtonElement>("[data-wiz-prov]").forEach((btn) => {
      btn.onclick = () => {
        d.aiProvider = btn.dataset.wizProv!;
        wizKeyTestResult = null;
        renderWizardStep();
      };
    });

    const gemKeyInp = document.getElementById("wiz-gem-key") as HTMLInputElement | null;
    if (gemKeyInp) {
      gemKeyInp.oninput = () => {
        d.geminiApiKey = gemKeyInp.value.trim();
      };
    }
    const toggleKeyBtn = document.getElementById("wiz-toggle-gem-key");
    if (toggleKeyBtn) {
      toggleKeyBtn.onclick = () => {
        wizGemKeyVisible = !wizGemKeyVisible;
        if (gemKeyInp) gemKeyInp.type = wizGemKeyVisible ? "text" : "password";
        toggleKeyBtn.textContent = wizGemKeyVisible ? "Hide" : "Show";
      };
    }
    const gemModelSel = document.getElementById("wiz-gem-model") as HTMLSelectElement | null;
    if (gemModelSel) {
      gemModelSel.onchange = () => {
        d.geminiModel = gemModelSel.value;
      };
    }
    const testKeyBtn = document.getElementById("wiz-test-gem-key") as HTMLButtonElement | null;
    if (testKeyBtn) {
      testKeyBtn.onclick = async () => {
        wizKeyTesting = true;
        testKeyBtn.disabled = true;
        wizKeyTestResult = { cls: "warn", text: "Checking API key via metadata endpoint (0 tokens)…" };
        const msgEl = document.getElementById("wiz-gem-test-msg");
        if (msgEl) {
          msgEl.style.display = "block";
          msgEl.className = "ai-test-msg";
          msgEl.textContent = wizKeyTestResult.text;
        }
        try {
          const res = await invoke<GeminiKeyTestResult>("test_gemini_key", {
            apiKey: d.geminiApiKey,
            model: d.geminiModel,
          });
          const cls = res.valid ? (res.modelAvailable ? "ok" : "warn") : "err";
          wizKeyTestResult = { cls, text: res.message };
          if (msgEl) {
            msgEl.className = `ai-test-msg ${cls}`;
            msgEl.textContent = res.message;
          }
          showToast(res.message, res.valid ? (res.modelAvailable ? "success" : "warning") : "error");
        } catch (err) {
          wizKeyTestResult = { cls: "err", text: String(err) };
          if (msgEl) {
            msgEl.className = "ai-test-msg err";
            msgEl.textContent = String(err);
          }
          showToast(String(err), "error");
        } finally {
          wizKeyTesting = false;
          testKeyBtn.disabled = false;
        }
      };
    }

    const ollUrlInp = document.getElementById("wiz-oll-url") as HTMLInputElement | null;
    if (ollUrlInp) {
      ollUrlInp.oninput = () => {
        d.ollamaUrl = ollUrlInp.value.trim() || "http://localhost:11434";
      };
    }
    const ollModelInp = document.getElementById("wiz-oll-model") as HTMLInputElement | null;
    if (ollModelInp) {
      ollModelInp.oninput = () => {
        d.ollamaModel = ollModelInp.value.trim() || "llama3.2";
      };
    }
  }
}

export function openOnboarding(): void {
  if (state.miniMode) return;
  const backdrop = document.getElementById("wizard-backdrop");
  if (!backdrop) return;

  origLanguage = state.settings.language;
  step = 1;
  wizGemKeyVisible = false;
  wizKeyTesting = false;
  wizKeyTestResult = null;

  draft = {
    defaultDownloadDir: state.settings.defaultDownloadDir,
    theme: state.settings.theme,
    uiTemplate: state.settings.uiTemplate,
    windowEffect: state.settings.windowEffect,
    defaultPreset: state.settings.defaultPreset,
    language: state.settings.language,
    aiProvider: state.settings.aiProvider,
    geminiApiKey: state.settings.geminiApiKey,
    geminiModel: state.settings.geminiModel,
    ollamaUrl: state.settings.ollamaUrl,
    ollamaModel: state.settings.ollamaModel,
  };

  renderWizardStep();
  backdrop.classList.add("open");
}

export function closeOnboarding(): void {
  const backdrop = document.getElementById("wizard-backdrop");
  if (backdrop) backdrop.classList.remove("open");
  revertPreview();
  draft = null;
}

async function skipSetup() {
  revertPreview();
  state.settings.onboardingDone = true;
  try {
    await invoke("save_settings", { settings: state.settings });
    state.settingsDirty = false;
    updateSaveSettingsButton();
  } catch (err) {
    showToast(String(err), "error");
  }
  document.getElementById("wizard-backdrop")?.classList.remove("open");
  draft = null;
}

async function finishSetup() {
  if (!draft) return;
  const d = draft;

  state.settings.defaultDownloadDir = d.defaultDownloadDir.trim();
  state.settings.theme = d.theme;
  state.settings.uiTemplate = d.uiTemplate;
  state.settings.windowEffect = d.windowEffect;
  state.settings.defaultPreset = d.defaultPreset;
  state.settings.language = d.language;
  state.settings.aiProvider = d.aiProvider;
  state.settings.geminiApiKey = d.geminiApiKey.trim();
  state.settings.geminiModel = d.geminiModel.trim() || "gemini-3.5-flash-lite";
  state.settings.ollamaUrl = d.ollamaUrl.trim() || "http://localhost:11434";
  state.settings.ollamaModel = d.ollamaModel.trim() || "llama3.2";
  state.settings.onboardingDone = true;
  origLanguage = state.settings.language;

  state.preset = DOWNLOAD_PRESETS.includes(state.settings.defaultPreset)
    ? state.settings.defaultPreset
    : state.preset;
  const presetSel = document.getElementById("preset-select") as HTMLSelectElement | null;
  if (presetSel) presetSel.value = state.preset;
  const searchPresetSel = document.getElementById("search-preset-select") as HTMLSelectElement | null;
  if (searchPresetSel) searchPresetSel.value = state.preset;

  state.sidebarCollapsed = state.settings.uiTemplate === "focus";
  const sb = document.getElementById("sidebar");
  if (sb) {
    sb.classList.remove("force-open");
    sb.classList.toggle("collapsed", state.sidebarCollapsed);
  }
  const rbtn = document.getElementById("rail-toggle-btn");
  if (rbtn) rbtn.textContent = state.sidebarCollapsed ? "›" : "‹";

  try {
    await invoke("save_settings", { settings: state.settings });
    state.settingsDirty = false;
    updateSaveSettingsButton();
  } catch (err) {
    showToast(String(err), "error");
    return;
  }

  await applyAppearance(
    state.settings.theme,
    state.settings.uiTemplate,
    state.settings.windowEffect || "none"
  );
  appBus.applyTranslations();
  updateSidebarAiStatus();
  if (state.view === "settings") {
    appBus.renderSettingsTab();
  }

  document.getElementById("wizard-backdrop")?.classList.remove("open");
  draft = null;
  showToast("Setup complete — preferences saved", "success");
}

export function bindWizardEvents(): void {
  const backdrop = document.getElementById("wizard-backdrop");
  if (backdrop) {
    backdrop.onclick = (e) => {
      if (e.target === backdrop) closeOnboarding();
    };
  }

  const closeBtn = document.getElementById("wiz-close-btn");
  if (closeBtn) closeBtn.onclick = () => closeOnboarding();

  const skipBtn = document.getElementById("wiz-skip-btn");
  if (skipBtn) skipBtn.onclick = () => void skipSetup();

  const backBtn = document.getElementById("wiz-back-btn");
  if (backBtn) {
    backBtn.onclick = () => {
      if (step > 1) {
        step--;
        renderWizardStep();
      }
    };
  }

  const nextBtn = document.getElementById("wiz-next-btn");
  if (nextBtn) {
    nextBtn.onclick = () => {
      if (step < 4) {
        step++;
        renderWizardStep();
      }
    };
  }

  const finishBtn = document.getElementById("wiz-finish-btn");
  if (finishBtn) {
    finishBtn.onclick = () => void finishSetup();
  }

  const stepsBar = document.getElementById("wiz-steps-bar");
  if (stepsBar) {
    stepsBar.onclick = (e) => {
      const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-wiz-step]");
      if (!btn?.dataset.wizStep || !draft) return;
      const targetStep = Number(btn.dataset.wizStep);
      if (targetStep >= 1 && targetStep <= 4) {
        step = targetStep;
        renderWizardStep();
      }
    };
  }

  // Handle Escape even when focus is inside an input/select in the wizard
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    const wb = document.getElementById("wizard-backdrop");
    if (wb?.classList.contains("open")) {
      e.preventDefault();
      e.stopPropagation();
      closeOnboarding();
    }
  });
}
