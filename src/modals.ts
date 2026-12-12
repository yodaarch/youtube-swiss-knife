import { invoke } from "@tauri-apps/api/core";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  $,
  appBus,
  ensureSettingsSynced,
  esc,
  fmtBytes,
  fmtUsd,
  refreshAiUsage,
  showToast,
  state,
  syncGlobalProgress,
} from "./state";
import type { AiPreflight, AiSummaryResult, FormatInfo, VideoItem } from "./types";

export async function openFormatPicker(item: VideoItem | null) {
  if (!item) {
    showToast("Select a video first.", "info");
    return;
  }
  await ensureSettingsSynced();
  state.formatItem = item;
  $("format-modal-title").textContent = `Streams — ${item.title.slice(0, 56)}`;
  $("format-modal-title").title = item.title;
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
          <td style="font-weight:700;color:var(--accent-soft-fg)">${esc(f.formatId)}</td>
          <td>${esc(f.ext)}</td>
          <td>${esc(f.resolution)}</td>
          <td style="color:var(--text-muted)">${f.fps ? Math.round(f.fps) : "—"}</td>
          <td style="color:var(--text-muted)" title="${esc(f.note)}">${codecs}</td>
          <td style="text-align:end;font-variant-numeric:tabular-nums">${fmtBytes(f.filesize)}</td>
          <td style="text-align:end"><button class="btn btn-primary btn-sm" data-dl-fmt="${esc(f.formatId)}">Download</button></td>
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

function setAiControlsDisabled(disabled: boolean) {
  $<HTMLButtonElement>("ai-regen-btn").disabled = disabled;
  $<HTMLSelectElement>("ai-style-select").disabled = disabled;
}

function renderAiResult(res: AiSummaryResult) {
  state.aiLastResult = res;
  state.aiText = res.summary;
  $("ai-confirm-card").classList.add("hidden");
  const meta = $("ai-meta-bar");
  meta.classList.remove("hidden");

  const badge = res.cached
    ? `<span class="ai-badge cached">⚡ Cached · 0 tokens used</span>`
    : res.provider === "ollama"
      ? `<span class="ai-badge cached">🖥 Local Ollama · $0.00</span>`
      : `<span class="ai-badge live">✨ ${esc(res.model)} · ${fmtUsd(res.estimatedCostUsd)}</span>`;

  const tokenText = res.cached
    ? `Orig: ${res.model} · ${(res.inputTokens + res.outputTokens + res.thoughtTokens).toLocaleString()} tok saved`
    : `${res.inputTokens.toLocaleString()} in + ${res.outputTokens.toLocaleString()} out${res.thoughtTokens > 0 ? ` + ${res.thoughtTokens.toLocaleString()} thought` : ""}${res.cachedInputTokens > 0 ? ` (${res.cachedInputTokens.toLocaleString()} ctx-cached)` : ""}`;

  const compactText =
    res.savedPercent > 0
      ? `· Compacted ${res.savedPercent}%${res.wasTruncated ? " (sampled to budget)" : ""}`
      : res.wasTruncated
        ? "· Sampled to budget"
        : "";

  meta.innerHTML = `${badge}<span>${esc(tokenText)} ${esc(compactText)}</span>`;
  const pre = $("ai-summary-text");
  pre.style.display = "block";
  pre.textContent = res.summary;
}

function renderAiConfirm(item: VideoItem, style: string, preflight: AiPreflight, forceRefresh: boolean) {
  state.aiPendingItem = item;
  state.aiPendingForce = forceRefresh;
  state.aiLastPreflight = preflight;
  state.aiText = "";

  $("ai-meta-bar").classList.add("hidden");
  $("ai-summary-text").style.display = "none";

  const reqBudget =
    preflight.dailyRequestLimit > 0
      ? `${preflight.todayRequests} / ${preflight.dailyRequestLimit} calls used today`
      : `${preflight.todayRequests} calls today (unlimited)`;
  const tokBudget =
    preflight.dailyTokenLimit > 0
      ? `${preflight.todayTotalTokens.toLocaleString()} / ${preflight.dailyTokenLimit.toLocaleString()} tok`
      : `${preflight.todayTotalTokens.toLocaleString()} tok used today`;

  const card = $("ai-confirm-card");
  card.classList.remove("hidden");
  card.innerHTML = `
    <div class="ai-confirm-title">
      <span>Quota Check Before Calling Gemini</span>
      ${forceRefresh ? `<span class="ai-badge warn">Regenerate · bypasses cache</span>` : `<span class="ai-badge live">Uncached · will cache result</span>`}
    </div>
    <div class="ai-confirm-grid">
      <div class="ai-stat-box">
        <div class="ai-stat-label">Model &amp; Guardrails</div>
        <div class="ai-stat-val">${esc(preflight.model)}</div>
        <div class="ai-stat-sub">Thinking: ${esc(preflight.thinkingLevel)} · Max out: ${preflight.maxOutputTokens.toLocaleString()} tok · Stateless</div>
      </div>
      <div class="ai-stat-box">
        <div class="ai-stat-label">Estimated Cost</div>
        <div class="ai-stat-val" style="color:var(--success)">~${fmtUsd(preflight.estimatedCostUsd)}</div>
        <div class="ai-stat-sub">~${preflight.estimatedInputTokens.toLocaleString()} input tok · Max cap ${fmtUsd(preflight.estimatedMaxCostUsd)}</div>
      </div>
      <div class="ai-stat-box">
        <div class="ai-stat-label">Transcript Compaction</div>
        <div class="ai-stat-val">${preflight.compactedChars.toLocaleString()} chars ${preflight.savedPercent > 0 ? `(-${preflight.savedPercent}%)` : ""}</div>
        <div class="ai-stat-sub">From ${preflight.rawChars.toLocaleString()} raw chars${preflight.wasTruncated ? " · Head+Mid+Tail sampled" : ""}</div>
      </div>
      <div class="ai-stat-box">
        <div class="ai-stat-label">Daily Quota Remaining</div>
        <div class="ai-stat-val">${esc(reqBudget)}</div>
        <div class="ai-stat-sub">${esc(tokBudget)}</div>
      </div>
    </div>
    <div class="dock-group" style="justify-content:flex-end;margin-top:4px">
      <button id="ai-confirm-cancel-btn" class="btn btn-sm" type="button">Cancel (0 tokens)</button>
      <button id="ai-confirm-send-btn" class="btn btn-primary btn-sm" type="button">✨ Send to Gemini (~${preflight.estimatedInputTokens.toLocaleString()} tok)</button>
    </div>
  `;

  $("ai-confirm-cancel-btn").onclick = () => {
    card.classList.add("hidden");
    const pre = $("ai-summary-text");
    pre.style.display = "block";
    if (state.aiLastResult) {
      renderAiResult(state.aiLastResult);
    } else {
      pre.textContent = "Cancelled — 0 API tokens were used.";
    }
  };

  $("ai-confirm-send-btn").onclick = () => {
    void executeAiSummary(item, style, forceRefresh);
  };
}

async function executeAiSummary(item: VideoItem, style: string, forceRefresh: boolean) {
  if (state.aiBusy) return;
  state.aiBusy = true;
  setAiControlsDisabled(true);
  $("ai-confirm-card").classList.add("hidden");
  $("ai-meta-bar").classList.add("hidden");
  const pre = $("ai-summary-text");
  pre.style.display = "block";
  pre.textContent =
    state.settings.aiProvider === "gemini"
      ? `Generating summary with ${state.settings.geminiModel || "gemini-3.5-flash-lite"}…`
      : "Generating local summary with Ollama…";
  state.busyCount++;
  syncGlobalProgress();
  try {
    const res = await invoke<AiSummaryResult>("summarize_video", {
      url: item.url,
      style,
      title: item.title,
      forceRefresh,
    });
    renderAiResult(res);
    void refreshAiUsage(true);
  } catch (err) {
    pre.textContent = `Error: ${err}`;
    showToast(String(err), "error");
    void refreshAiUsage(true);
  } finally {
    state.aiBusy = false;
    setAiControlsDisabled(false);
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

export async function runAiSummary(
  item: VideoItem | null,
  style = state.aiStyle,
  forceRefresh = false,
  requireClickIfUncachedGemini = false
) {
  if (!item) {
    showToast("Select a video first.", "info");
    return;
  }
  if (state.aiBusy) {
    showToast("An AI request is already running — please wait.", "warning");
    return;
  }
  await ensureSettingsSynced();
  if (state.settings.aiProvider !== "gemini" && state.settings.aiProvider !== "ollama") {
    showToast("Choose Gemini or Ollama in Settings → AI Summary first.", "warning");
    appBus.openAiSettings();
    return;
  }

  const sameVideo = state.aiUrl === item.url;
  if (!sameVideo) state.aiLastResult = null;
  state.aiTitle = item.title;
  state.aiUrl = item.url;
  state.aiStyle = style;
  state.aiPendingItem = item;
  $<HTMLSelectElement>("ai-style-select").value = style;
  $("ai-modal-title").textContent = `✨ AI Summary — ${item.title.slice(0, 48)}`;
  $("ai-modal-title").title = item.title;
  $("ai-confirm-card").classList.add("hidden");
  $("ai-meta-bar").classList.add("hidden");
  const pre = $("ai-summary-text");
  pre.style.display = "block";
  pre.textContent = forceRefresh
    ? "Compacting transcript & calculating token estimate…"
    : "Checking local cache & compacting transcript…";
  $("ai-backdrop").classList.add("open");

  state.aiBusy = true;
  setAiControlsDisabled(true);
  state.busyCount++;
  syncGlobalProgress();
  let autoExecute = false;
  try {
    const preflight = await invoke<AiPreflight>("prepare_ai_summary", {
      url: item.url,
      style,
      forceRefresh,
    });
    if (preflight.status === "cached" && preflight.cachedResult) {
      renderAiResult(preflight.cachedResult);
      void refreshAiUsage(true);
    } else if (
      preflight.status === "confirm" ||
      (requireClickIfUncachedGemini && preflight.provider === "gemini")
    ) {
      renderAiConfirm(item, style, preflight, forceRefresh);
    } else {
      autoExecute = true;
    }
  } catch (err) {
    pre.textContent = `Error: ${err}`;
    showToast(String(err), "error");
    void refreshAiUsage(true);
  } finally {
    state.aiBusy = false;
    setAiControlsDisabled(false);
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }

  if (autoExecute) {
    await executeAiSummary(item, style, forceRefresh);
  }
}

export function renderBookmarksDrawer() {
  const q = $<HTMLInputElement>("bm-search").value.trim().toLowerCase();
  const list = state.bookmarks.filter(
    (b) => !q || b.name.toLowerCase().includes(q) || b.url.toLowerCase().includes(q)
  );
  const host = $("bm-list");
  if (list.length === 0) {
    host.innerHTML = `<div style="text-align:center;padding:34px;color:var(--text-muted)">No saved bookmarks yet. Save a channel or playlist in Explorer to search or fetch it anytime.</div>`;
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
        <div class="dock-group" style="flex-shrink:0">
          <button class="btn btn-primary btn-sm" data-bm-fetch="${realIdx}">Fetch</button>
          <button class="btn btn-sm" data-bm-del="${realIdx}">✕</button>
        </div>
      </div>`;
    })
    .join("");
}

export function openBookmarksDrawer() {
  renderBookmarksDrawer();
  $("bm-backdrop").classList.add("open");
}

export function bindModalEvents() {
  const aiDock = document.querySelector<HTMLElement>("#ai-backdrop .modal-header .dock-group");
  if (aiDock) aiDock.style.flexShrink = "0";
  $("format-close-btn").style.flexShrink = "0";
  $("bm-close-btn").style.flexShrink = "0";

  // Bookmarks Drawer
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
        appBus.switchView("explorer");
        void appBus.doFetch();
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
      void appBus.doDownload([state.formatItem], btn.dataset.dlFmt!);
    }
  };

  // AI Summary Modal
  $("ai-close-btn").onclick = () => $("ai-backdrop").classList.remove("open");
  $("ai-backdrop").onclick = (e) => {
    if (e.target === $("ai-backdrop")) $("ai-backdrop").classList.remove("open");
  };
  const resolveModalItem = (): VideoItem | null =>
    state.aiPendingItem ||
    state.items.find((i) => i.url === state.aiUrl) ||
    state.searchItems.find((i) => i.url === state.aiUrl) ||
    null;

  $("ai-style-select").onchange = () => {
    void runAiSummary(resolveModalItem(), $<HTMLSelectElement>("ai-style-select").value, false, true);
  };
  $("ai-regen-btn").onclick = () => {
    void runAiSummary(resolveModalItem(), $<HTMLSelectElement>("ai-style-select").value, true, false);
  };
  $("ai-copy-btn").onclick = () => {
    if (!state.aiText.trim()) return showToast("Generate a summary first.", "info");
    navigator.clipboard.writeText(state.aiText);
    $("ai-copy-btn").textContent = "Copied ✓";
    setTimeout(() => ($("ai-copy-btn").textContent = "Copy"), 1500);
  };
  $("ai-save-btn").onclick = async () => {
    if (!state.aiText.trim()) return showToast("Generate a summary first.", "info");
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
}
