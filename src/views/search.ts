import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { attachHoverScrub } from "../components/scrub";
import { DOWNLOAD_PRESETS } from "../themes";
import {
  $,
  appBus,
  ensureSettingsSynced,
  esc,
  fmtDuration,
  fmtUploadDate,
  fmtUsd,
  fmtViewsShort,
  isAiConfigured,
  refreshAiUsage,
  setStatus,
  showToast,
  state,
  syncGlobalProgress,
} from "../state";
import type {
  AiCatalogPreflight,
  AiSearchResult,
  AiThemesResult,
  FetchResponse,
  VideoItem,
} from "../types";
import type { SearchDurationFilter, SearchMode, SearchSort, SearchSource } from "../state";

const STARTER_THEMES = [
  { label: "🎓 Coding Tutorials", query: "practical programming tutorials for beginners, no livestreams" },
  { label: "🏛 History Documentaries", query: "deep dive history documentaries over 15 minutes" },
  { label: "⚡ Tech & AI Explainers", query: "clear technical explainers on modern AI and software engineering" },
  { label: "💪 No-Equipment Workouts", query: "home workouts with no equipment under 25 minutes" },
  { label: "🍳 Fast Healthy Cooking", query: "quick high-protein meal prep recipes under 15 minutes" },
  { label: "🔬 Science Deep Dives", query: "fascinating physics and space science documentaries" },
  { label: "📈 Personal Finance", query: "practical investing and personal finance fundamentals, no clickbait" },
  { label: "🎧 Focus & Study Music", query: "long ambient focus music mixes for deep work over 1 hour" },
];

export function renderSearchViewShell(): string {
  return `
    <div id="search-hero" class="card search-hero landing">
      <div class="search-hero-head">
        <div class="search-hero-title-wrap">
          <div class="search-hero-title">🔍 YouTube Search Engine</div>
          <div class="search-hero-sub">Search across YouTube, a loaded channel/playlist, or your saved bookmarks by theme or criteria — then pick visual cards to download or summarize.</div>
        </div>
      </div>

      <div class="search-bar-main">
        <div class="input-wrap">
          <input id="search-query-input" class="input input-hero" type="text" placeholder="Search by subject, theme, or rules (e.g. 'ancient engineering documentaries under 30m, no shorts')…" />
          <button id="search-clear-input-btn" class="clear-input-btn" type="button" title="Clear">✕</button>
        </div>
        <button id="search-go-btn" class="btn btn-primary btn-hero" type="button">🔍 Search</button>
        <button id="search-stop-btn" class="btn btn-danger btn-hero" type="button" style="display:none">Stop</button>
      </div>

      <div class="search-controls-row">
        <div class="dock-group">
          <div class="segmented seg-sm" id="search-source-nav">
            <button class="seg-btn active" data-ssrc="youtube">🌐 YouTube Wide</button>
            <button class="seg-btn" data-ssrc="loaded" id="search-src-loaded-btn">📺 Loaded Channel (0)</button>
            <button class="seg-btn" data-ssrc="bookmarks" id="search-src-bm-btn">★ Bookmarks (0)</button>
          </div>
          <div class="segmented seg-sm" id="search-mode-nav">
            <button class="seg-btn active" data-smode="ai" title="Uses Gemini or Ollama for true semantic subject matching &amp; topic chips">✨ AI Semantic</button>
            <button class="seg-btn" data-smode="local" title="Instant YouTube/local search with 0 AI tokens">⚡ Fast Local (0 tok)</button>
          </div>
        </div>
        <div class="dock-group">
          <label id="search-expand-wrap" class="check-row" style="font-size:12px" title="Uses 1 tiny (~80 token) AI call to generate 2-3 targeted YouTube search queries for conceptual topics">
            <input id="search-expand-cb" type="checkbox" /> Smart AI query expansion
          </label>
          <select id="search-limit-select" class="select select-sm" title="Candidate videos to fetch from YouTube">
            <option value="20">20 videos</option>
            <option value="30" selected>30 videos</option>
            <option value="50">50 videos</option>
          </select>
        </div>
      </div>

      <div id="search-preflight-strip" class="ai-preflight-strip hidden"></div>
    </div>

    <div id="search-facets-card" class="card search-facets-card" style="display:none">
      <div class="search-facets-row">
        <div class="segmented seg-sm" id="search-dur-nav">
          <button class="seg-btn active" data-sdur="any">Any Length</button>
          <button class="seg-btn" data-sdur="short">&lt; 5m</button>
          <button class="seg-btn" data-sdur="medium">5–20m</button>
          <button class="seg-btn" data-sdur="long">20–60m</button>
          <button class="seg-btn" data-sdur="hour">&gt; 1h</button>
        </div>
        <div class="segmented seg-sm" id="search-type-nav">
          <button class="seg-btn active" data-stype="all">All</button>
          <button class="seg-btn" data-stype="no-shorts">No Shorts</button>
          <button class="seg-btn" data-stype="no-live">No Live</button>
        </div>
        <select id="search-sort-select" class="select select-sm">
          <option value="relevance">Sort: Relevance</option>
          <option value="views">Sort: Most Views</option>
          <option value="shortest">Sort: Shortest</option>
          <option value="longest">Sort: Longest</option>
        </select>
        <div class="segmented seg-sm" id="search-layout-nav">
          <button class="seg-btn active" data-slayout="grid" title="Visual Card Grid">▦ Cards</button>
          <button class="seg-btn" data-slayout="list" title="Compact List">☰ List</button>
        </div>
        <div class="dock-group" style="margin-inline-start:auto">
          <button id="search-themes-btn" class="btn btn-sm" type="button">🏷 Discover Themes</button>
          <button id="search-toggle-all-btn" class="btn btn-sm" type="button" style="display:none">Show All</button>
          <button id="search-send-exp-btn" class="btn btn-sm" type="button" title="Send current results to Explorer table">📺 Open in Explorer</button>
          <button id="search-reset-btn" class="btn btn-ghost btn-sm" type="button">✕ Clear</button>
        </div>
      </div>
      <div id="search-chips-strip" class="ai-chips-strip hidden"></div>
    </div>

    <div id="search-results-scroll" class="search-results-scroll">
      <div id="search-starter" class="search-starter-wrap">
        <div style="font-size:13px;font-weight:700;color:var(--text)">Try a subject or theme to discover videos</div>
        <div class="starter-grid" id="search-starter-chips">
          ${STARTER_THEMES.map(
            (st) => `<button class="topic-chip" data-starter-q="${esc(st.query)}" type="button">${esc(st.label)}</button>`
          ).join("")}
        </div>
      </div>
      <div id="search-grid" class="video-grid"></div>
    </div>

    <div id="search-selection-bar" class="card search-selection-bar hidden">
      <div class="dock-group">
        <strong id="search-sel-count" style="font-size:13px">0 selected</strong>
        <button id="search-sel-all-btn" class="btn btn-sm" type="button">Select All Visible</button>
        <button id="search-sel-clear-btn" class="btn btn-sm" type="button">Clear</button>
      </div>
      <div class="dock-group">
        <select id="search-preset-select" class="select select-sm">
          ${DOWNLOAD_PRESETS.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("")}
        </select>
        <button id="search-dl-sel-btn" class="btn btn-primary btn-sm" type="button">⬇ Download Selected</button>
        <button id="search-index-tx-btn" class="btn btn-sm" type="button" title="Index transcripts of selected videos for instant 0-token phrase search">💬 Index Transcripts</button>
        <button id="search-export-sel-btn" class="btn btn-sm" type="button">Export</button>
        <button id="search-batch-txt-btn" class="btn btn-sm" type="button">Batch .txt</button>
        <button id="search-sel-to-exp-btn" class="btn btn-sm" type="button">→ Send Selected to Explorer</button>
      </div>
    </div>
  `;
}

function getFilteredSearchItems(): VideoItem[] {
  const activeTopicIds =
    state.searchActiveTopic && state.searchThemes
      ? new Set(state.searchThemes.themes.find((t) => t.name === state.searchActiveTopic)?.videoIds ?? [])
      : null;

  const list = state.searchItems.filter((it) => {
    if (state.searchResult && state.searchMatchesOnly && !state.searchMatchMap.has(it.videoId)) {
      return false;
    }
    if (activeTopicIds && !activeTopicIds.has(it.videoId)) return false;

    if (state.searchTypeFilter === "no-live" && it.mediaType === "stream") return false;
    if (state.searchTypeFilter === "no-shorts") {
      if (it.url.includes("/shorts/") || (it.duration !== null && it.duration <= 62)) return false;
    }

    if (state.searchDuration !== "any") {
      if (it.duration === null) return false;
      if (state.searchDuration === "short" && it.duration >= 300) return false;
      if (state.searchDuration === "medium" && (it.duration < 300 || it.duration > 1200)) return false;
      if (state.searchDuration === "long" && (it.duration <= 1200 || it.duration > 3600)) return false;
      if (state.searchDuration === "hour" && it.duration <= 3600) return false;
    }
    return true;
  });

  if (state.searchSort === "views") {
    list.sort((a, b) => (b.views ?? -1) - (a.views ?? -1));
  } else if (state.searchSort === "shortest") {
    list.sort((a, b) => (a.duration ?? 1e9) - (b.duration ?? 1e9));
  } else if (state.searchSort === "longest") {
    list.sort((a, b) => (b.duration ?? -1) - (a.duration ?? -1));
  } else if (state.searchResult) {
    list.sort((a, b) => {
      const sa = state.searchMatchMap.get(a.videoId)?.score ?? -1;
      const sb = state.searchMatchMap.get(b.videoId)?.score ?? -1;
      return sb - sa;
    });
  }
  return list;
}

export function syncSearchSourceCounts() {
  const loadedBtn = document.getElementById("search-src-loaded-btn");
  if (loadedBtn) loadedBtn.textContent = `📺 Loaded Channel (${state.items.length})`;
  const bmBtn = document.getElementById("search-src-bm-btn");
  if (bmBtn) bmBtn.textContent = `★ Bookmarks (${state.bookmarks.length})`;
}

function renderSearchPreflightStrip() {
  const el = document.getElementById("search-preflight-strip");
  if (!el) return;
  const pf = state.searchPreflight;
  if (!pf) {
    el.classList.add("hidden");
    el.innerHTML = "";
    return;
  }
  el.classList.remove("hidden");
  const label =
    pf.action === "themes"
      ? "Discover Themes"
      : `AI Semantic Search "${state.searchPendingQuery.slice(0, 44)}"`;
  const capText =
    pf.dailyRequestLimit > 0
      ? `Today: ${pf.todayRequests}/${pf.dailyRequestLimit} calls`
      : `Today: ${pf.todayRequests} calls`;
  const capNote =
    pf.totalCount > pf.evaluatedCount ? ` (first ${pf.evaluatedCount} of ${pf.totalCount})` : "";

  el.innerHTML = `
    <div style="min-width:0;flex:1 1 320px">
      <strong>Quota Preview (${esc(label)}):</strong>
      1 Gemini call (ranks + generates topic chips) · <code>${esc(pf.model)}</code> (${esc(pf.thinkingLevel)}) ·
      <strong>${pf.evaluatedCount} videos</strong>${esc(capNote)} ·
      ~${pf.estimatedInputTokens.toLocaleString()} in tok ·
      <strong style="color:var(--success)">~${fmtUsd(pf.estimatedCostUsd)}</strong> ·
      <span style="color:var(--text-muted)">${esc(capText)}</span>
    </div>
    <div class="dock-group">
      <button id="sp-cancel" class="btn btn-sm" type="button">Cancel (0 tok)</button>
      <button id="sp-confirm" class="btn btn-primary btn-sm" type="button">✨ Confirm &amp; Run (1 call)</button>
    </div>
  `;
  $("sp-cancel").onclick = () => {
    state.searchPreflight = null;
    renderSearchPreflightStrip();
    showToast("Cancelled — 0 API tokens used", "info");
  };
  $("sp-confirm").onclick = () => {
    const action = pf.action;
    state.searchPreflight = null;
    renderSearchPreflightStrip();
    if (action === "themes") {
      void executeSearchThemes(state.searchPendingItems, false, state.searchMode === "local");
    } else {
      void executeSearchRank(state.searchPendingItems, state.searchPendingQuery, false, false);
    }
  };
}

function showAiNotConfiguredBanner(items: VideoItem[], query: string) {
  const el = document.getElementById("search-preflight-strip");
  if (!el) return;
  el.classList.remove("hidden");
  el.innerHTML = `
    <div style="min-width:0;flex:1 1 320px">
      <strong>AI Semantic mode is off:</strong> Connect your free <strong>Gemini API key</strong> (or local <strong>Ollama</strong>) in Settings for real conceptual AI ranking &amp; explanations — or switch to <strong>Fast Local</strong> (0 tokens).
    </div>
    <div class="dock-group">
      <button id="sp-open-ai-settings" class="btn btn-primary btn-sm" type="button">⚙ Setup Gemini / Ollama</button>
      <button id="sp-run-local" class="btn btn-sm" type="button">⚡ Run Fast Local (0 tok)</button>
    </div>
  `;
  $("sp-open-ai-settings").onclick = () => {
    el.classList.add("hidden");
    appBus.openAiSettings();
  };
  $("sp-run-local").onclick = () => {
    el.classList.add("hidden");
    setSearchMode("local");
    if (items.length > 0 && query) {
      void executeSearchRank(items, query, false, true);
    }
  };
}

export function renderSearchView() {
  syncSearchSourceCounts();
  document.querySelectorAll<HTMLButtonElement>("#search-source-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.ssrc === state.searchSource);
  });
  document.querySelectorAll<HTMLButtonElement>("#search-mode-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.smode === state.searchMode);
  });
  document.querySelectorAll<HTMLButtonElement>("#search-dur-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.sdur === state.searchDuration);
  });
  document.querySelectorAll<HTMLButtonElement>("#search-type-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.stype === state.searchTypeFilter);
  });
  document.querySelectorAll<HTMLButtonElement>("#search-layout-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.slayout === state.searchLayout);
  });
  const sortSel = document.getElementById("search-sort-select") as HTMLSelectElement | null;
  if (sortSel) sortSel.value = state.searchSort;
  const limitSel = document.getElementById("search-limit-select") as HTMLSelectElement | null;
  if (limitSel) limitSel.value = String(state.searchLimit);
  const expandCb = document.getElementById("search-expand-cb") as HTMLInputElement | null;
  if (expandCb) expandCb.checked = state.searchExpandAi;

  const hasItems = state.searchItems.length > 0;
  const hero = $("search-hero");
  hero.classList.toggle("landing", !hasItems);
  $("search-facets-card").style.display = hasItems ? "flex" : "none";
  $("search-starter").style.display = hasItems ? "none" : "flex";

  // Show/hide query expansion & result limit based on source/mode
  const isYt = state.searchSource === "youtube";
  $("search-limit-select").style.display = isYt ? "inline-flex" : "none";
  $("search-expand-wrap").style.display = isYt && state.searchMode === "ai" ? "inline-flex" : "none";

  // Toggle "Show All / Matches Only"
  const toggleBtn = $("search-toggle-all-btn");
  if (state.searchResult) {
    toggleBtn.style.display = "inline-flex";
    toggleBtn.textContent = state.searchMatchesOnly
      ? `Show All (${state.searchItems.length})`
      : `Matches Only (${state.searchResult.matches.length})`;
  } else {
    toggleBtn.style.display = "none";
  }

  // Render Topic Chips + AI result telemetry strip
  const chipsEl = $("search-chips-strip");
  const chipsHtml: string[] = [];
  if (state.searchResult) {
    const r = state.searchResult;
    const badge = r.cached
      ? `<span class="ai-badge cached">⚡ Cached · 0 tok</span>`
      : r.provider === "local"
        ? `<span class="ai-badge warn">⚡ Fast Local · 0 tok</span>`
        : r.provider === "ollama"
          ? `<span class="ai-badge cached">🖥 Ollama · $0.00</span>`
          : `<span class="ai-badge live">✨ ${esc(r.model)} · ${(r.inputTokens + r.outputTokens + r.thoughtTokens).toLocaleString()} tok · ${fmtUsd(r.estimatedCostUsd)}</span>`;
    chipsHtml.push(
      badge,
      `<span style="font-size:12px;font-weight:700">${r.matches.length} / ${r.evaluatedCount} matched</span>`
    );
  }
  if (state.searchThemes && state.searchThemes.themes.length > 0) {
    chipsHtml.push(
      `<button class="topic-chip ${state.searchActiveTopic === null ? "active" : ""}" data-stopic="" type="button">All Topics</button>`
    );
    for (const g of state.searchThemes.themes) {
      const act = state.searchActiveTopic === g.name ? "active" : "";
      chipsHtml.push(
        `<button class="topic-chip ${act}" data-stopic="${esc(g.name)}" title="${esc(g.description)}" type="button">${esc(g.name)} <span class="chip-count">(${g.videoIds.length})</span></button>`
      );
    }
    if (state.searchActiveTopic) {
      const grp = state.searchThemes.themes.find((t) => t.name === state.searchActiveTopic);
      if (grp) {
        chipsHtml.push(
          `<button class="btn btn-primary btn-xs" data-sact="select-topic" type="button">✓ Select Topic (${grp.videoIds.length})</button>`
        );
      }
    }
  }
  if (chipsHtml.length > 0) {
    chipsEl.classList.remove("hidden");
    chipsEl.innerHTML = chipsHtml.join("");
  } else {
    chipsEl.classList.add("hidden");
    chipsEl.innerHTML = "";
  }

  renderSearchPreflightStrip();

  // Render visual cards
  const grid = $("search-grid");
  grid.classList.toggle("list-mode", state.searchLayout === "list");

  const visible = getFilteredSearchItems();
  if (!hasItems) {
    grid.innerHTML = "";
  } else if (visible.length === 0) {
    grid.innerHTML = `<div style="grid-column:1/-1;text-align:center;padding:42px;color:var(--text-muted)">No videos match your current filters. Try clicking <strong>Show All</strong> or adjusting duration/type filters.</div>`;
  } else {
    grid.innerHTML = visible
      .map((item) => {
        const selected = state.searchSelectedIds.has(item.videoId);
        const match = state.searchMatchMap.get(item.videoId);
        const thumb =
          item.thumbnailUrl ||
          (item.videoId.length === 11 ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : "");
        const durText = item.mediaType === "stream" ? "LIVE" : fmtDuration(item.duration);
        const upload = fmtUploadDate(item.uploadDate);
        const metaParts = [esc(item.channel || "YouTube"), fmtViewsShort(item.views), upload].filter(Boolean);
        const detailHtml = match
          ? `<div class="vcard-reason" title="${esc(match.reason)}">✨ ${esc(match.reason)}</div>`
          : item.description
            ? `<div class="vcard-desc" title="${esc(item.description)}">${esc(item.description)}</div>`
            : "";

        return `<article class="video-card ${selected ? "selected" : ""}" data-svid="${esc(item.videoId)}">
          <div class="vcard-thumb" data-card-open="${esc(item.videoId)}">
            ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" />` : ""}
            <label class="vcard-check-wrap" title="Select video">
              <input class="vcard-checkbox" type="checkbox" data-card-check="${esc(item.videoId)}" ${selected ? "checked" : ""} />
            </label>
            ${match ? `<span class="vcard-score">${match.score}%</span>` : ""}
            <span class="vcard-dur">${esc(durText)}</span>
          </div>
          <div class="vcard-body">
            <div class="vcard-title" data-card-toggle="${esc(item.videoId)}" title="${esc(item.title)}">${esc(item.title)}</div>
            <div class="vcard-meta">${metaParts.join(" · ")}</div>
            ${detailHtml}
            <div class="vcard-actions">
              <button class="btn btn-primary btn-xs" data-card-act="dl" data-svid="${esc(item.videoId)}" type="button">⬇ Download</button>
              <button class="btn btn-xs" data-card-act="ai" data-svid="${esc(item.videoId)}" type="button">✨ Summary</button>
              <button class="btn btn-xs" data-card-act="tx" data-svid="${esc(item.videoId)}" type="button" title="Index transcript for instant phrase search">💬 Index</button>
              <button class="btn btn-xs" data-card-act="fmt" data-svid="${esc(item.videoId)}" type="button" title="Pick exact stream/format">🎛</button>
              <button class="btn btn-ghost btn-xs" data-card-act="open" data-svid="${esc(item.videoId)}" type="button" title="Open on YouTube">↗</button>
            </div>
          </div>
        </article>`;
      })
      .join("");
  }

  // Sticky bottom selection bar
  const selBar = $("search-selection-bar");
  const selCount = state.searchSelectedIds.size;
  selBar.classList.toggle("hidden", selCount === 0);
  if (selCount > 0) {
    $("search-sel-count").textContent = `${selCount} selected`;
    $<HTMLSelectElement>("search-preset-select").value = state.preset;
  }
}

function setSearchMode(mode: SearchMode) {
  state.searchMode = mode;
  document.querySelectorAll<HTMLButtonElement>("#search-mode-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.smode === mode);
  });
  renderSearchView();
}

export function setSearchSource(src: SearchSource) {
  state.searchSource = src;
  document.querySelectorAll<HTMLButtonElement>("#search-source-nav .seg-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.ssrc === src);
  });
  renderSearchView();
}

function applySearchResult(res: AiSearchResult) {
  state.searchResult = res;
  state.searchMatchMap.clear();
  for (const m of res.matches) state.searchMatchMap.set(m.videoId, m);
  state.searchMatchesOnly = res.matches.length > 0;
  state.searchSort = "relevance";
  $<HTMLSelectElement>("search-sort-select").value = "relevance";

  if (res.themes && res.themes.length > 0) {
    state.searchThemes = {
      themes: res.themes,
      evaluatedCount: res.evaluatedCount,
      cached: res.cached,
      provider: res.provider,
      model: res.model,
      inputTokens: 0,
      outputTokens: 0,
      thoughtTokens: 0,
      estimatedCostUsd: 0,
      createdAt: res.createdAt,
    };
    state.searchActiveTopic = null;
  }

  // Auto-select top matches so Download Selected is 1 click away!
  state.searchSelectedIds.clear();
  for (const m of res.matches) state.searchSelectedIds.add(m.videoId);

  renderSearchView();
  void refreshAiUsage(true);

  const meta = res.cached
    ? "cached · 0 tok"
    : res.provider === "local"
      ? "Fast Local · 0 tok"
      : res.provider === "ollama"
        ? "Ollama · local"
        : `${(res.inputTokens + res.outputTokens + res.thoughtTokens).toLocaleString()} tok · ${fmtUsd(res.estimatedCostUsd)}`;
  const msg = `Found ${res.matches.length} match(es) out of ${res.evaluatedCount} videos (${meta})`;
  setStatus(msg);
  showToast(msg, res.matches.length > 0 ? "success" : "warning");
}

function applySearchThemes(res: AiThemesResult) {
  state.searchThemes = res;
  state.searchActiveTopic = null;
  renderSearchView();
  void refreshAiUsage(true);
  const msg = `Grouped ${res.evaluatedCount} videos into ${res.themes.length} theme(s)`;
  setStatus(msg);
  showToast(msg, "success");
}

function setSearchBusyUi(busy: boolean) {
  $<HTMLButtonElement>("search-go-btn").disabled = busy;
  $<HTMLButtonElement>("search-themes-btn").disabled = busy;
  $("search-stop-btn").style.display = state.fetching ? "inline-flex" : "none";
}

async function executeSearchRank(
  items: VideoItem[],
  query: string,
  forceRefresh: boolean,
  useLocalMode: boolean
) {
  if (state.aiBusy) return;
  state.aiBusy = true;
  setSearchBusyUi(true);
  state.busyCount++;
  setStatus(
    useLocalMode
      ? `Filtering ${items.length} videos locally…`
      : `Ranking ${Math.min(items.length, 250)} videos + extracting themes (1 AI call)…`
  );
  syncGlobalProgress();
  try {
    const res = await invoke<AiSearchResult>("run_ai_catalog_search", {
      items,
      query,
      scope: state.searchSource,
      forceRefresh,
      useLocalMode,
    });
    applySearchResult(res);
  } catch (err) {
    setStatus(String(err));
    showToast(String(err), "error");
    void refreshAiUsage(true);
  } finally {
    state.aiBusy = false;
    setSearchBusyUi(false);
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

async function executeSearchThemes(items: VideoItem[], forceRefresh: boolean, useLocalMode: boolean) {
  if (state.aiBusy) return;
  state.aiBusy = true;
  setSearchBusyUi(true);
  state.busyCount++;
  setStatus(
    useLocalMode
      ? `Grouping ${items.length} videos locally by keywords…`
      : `Discovering themes across ${Math.min(items.length, 250)} videos…`
  );
  syncGlobalProgress();
  try {
    const res = await invoke<AiThemesResult>("discover_ai_themes", {
      items,
      forceRefresh,
      useLocalMode,
    });
    applySearchThemes(res);
  } catch (err) {
    setStatus(String(err));
    showToast(String(err), "error");
    void refreshAiUsage(true);
  } finally {
    state.aiBusy = false;
    setSearchBusyUi(false);
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }
}

export async function triggerSearchEngine(queryOverride?: string) {
  const input = $<HTMLInputElement>("search-query-input");
  if (queryOverride !== undefined) input.value = queryOverride;
  const query = input.value.trim();
  state.searchQuery = query;

  if (!query) {
    showToast("Enter a subject, theme, or question to search.", "info");
    input.focus();
    return;
  }
  if (state.aiBusy || state.fetching) {
    showToast("Wait for the current search or AI request to finish.", "warning");
    return;
  }

  await ensureSettingsSynced();
  const useLocal = state.searchMode === "local";

  // Never pretend keyword matching is AI if the user chose AI Semantic mode without configuring a provider!
  if (!useLocal && !isAiConfigured()) {
    showAiNotConfiguredBanner(state.searchSource === "loaded" ? state.items : state.searchItems, query);
    return;
  }

  state.searchPreflight = null;
  let candidates: VideoItem[] = [];

  if (state.searchSource === "youtube") {
    state.fetching = true;
    setSearchBusyUi(true);
    setStatus(
      !useLocal && state.searchExpandAi
        ? `Expanding query with AI & fetching YouTube candidates…`
        : `Searching YouTube for "${query.slice(0, 44)}"…`
    );
    syncGlobalProgress();
    try {
      const resp = await invoke<FetchResponse>("fetch_youtube_candidates", {
        query,
        limit: state.searchLimit,
        expandWithAi: !useLocal && state.searchExpandAi,
      });
      candidates = resp.items;
      state.searchItems = candidates;
      state.searchResult = null;
      state.searchMatchMap.clear();
      state.searchThemes = null;
      state.searchActiveTopic = null;
      state.searchSelectedIds.clear();
      renderSearchView();
      if (candidates.length === 0) {
        showToast("YouTube returned no videos for that search.", "warning");
        setStatus("No results found");
        return;
      }
    } catch (err) {
      setStatus(String(err));
      showToast(String(err), "error");
      return;
    } finally {
      state.fetching = false;
      setSearchBusyUi(false);
      syncGlobalProgress();
    }
  } else if (state.searchSource === "loaded") {
    if (state.items.length === 0) {
      showToast("No channel or playlist loaded in Explorer yet — switch to YouTube Wide or load one in Explorer.", "warning");
      return;
    }
    candidates = state.items;
    state.searchItems = candidates;
    state.searchResult = null;
    state.searchMatchMap.clear();
    state.searchActiveTopic = null;
    state.searchSelectedIds.clear();
    renderSearchView();
  } else {
    // Saved Bookmarks
    if (state.bookmarks.length === 0) {
      showToast("Save at least one channel or playlist bookmark in Explorer first.", "warning");
      return;
    }
    state.fetching = true;
    setSearchBusyUi(true);
    setStatus(`Fetching recent videos across ${Math.min(state.bookmarks.length, 10)} saved bookmark(s)…`);
    syncGlobalProgress();
    try {
      const resp = await invoke<FetchResponse>("fetch_bookmark_candidates", { perBookmarkLimit: 15 });
      candidates = resp.items;
      state.searchItems = candidates;
      state.searchResult = null;
      state.searchMatchMap.clear();
      state.searchThemes = null;
      state.searchActiveTopic = null;
      state.searchSelectedIds.clear();
      renderSearchView();
      if (candidates.length === 0) {
        showToast("No videos found across your saved bookmarks.", "warning");
        return;
      }
    } catch (err) {
      setStatus(String(err));
      showToast(String(err), "error");
      return;
    } finally {
      state.fetching = false;
      setSearchBusyUi(false);
      syncGlobalProgress();
    }
  }

  // Fast Local mode on YouTube Wide: show the YouTube results immediately as visual cards (0 AI tokens!)
  if (useLocal && state.searchSource === "youtube") {
    const localRes = await invoke<AiSearchResult>("run_ai_catalog_search", {
      items: candidates,
      query,
      scope: "youtube",
      forceRefresh: false,
      useLocalMode: true,
    });
    // Keep all YouTube results visible in Fast Local mode even if wording differs from title
    state.searchResult = localRes;
    state.searchMatchMap.clear();
    for (const m of localRes.matches) state.searchMatchMap.set(m.videoId, m);
    state.searchMatchesOnly = false;
    if (localRes.themes.length > 0) {
      state.searchThemes = {
        themes: localRes.themes,
        evaluatedCount: localRes.evaluatedCount,
        cached: false,
        provider: "local",
        model: "local-keywords",
        inputTokens: 0,
        outputTokens: 0,
        thoughtTokens: 0,
        estimatedCostUsd: 0,
        createdAt: localRes.createdAt,
      };
    }
    renderSearchView();
    setStatus(`Loaded ${candidates.length} YouTube video(s) (Fast Local · 0 tokens)`);
    showToast(`Loaded ${candidates.length} YouTube video(s)`, "success");
    return;
  }

  // Preflight check (disk cache hit -> 0 tokens; Gemini confirm -> inline preview; Ollama/no-confirm -> run!)
  state.aiBusy = true;
  setSearchBusyUi(true);
  state.busyCount++;
  syncGlobalProgress();
  let autoRun = false;
  try {
    const pf = await invoke<AiCatalogPreflight>("prepare_ai_catalog_search", {
      items: candidates,
      query,
      scope: state.searchSource,
      forceRefresh: false,
      useLocalMode: useLocal,
    });
    if (pf.status === "cached" && pf.cachedSearch) {
      applySearchResult(pf.cachedSearch);
    } else if (pf.status === "confirm") {
      state.searchPreflight = pf;
      state.searchPendingItems = candidates;
      state.searchPendingQuery = query;
      renderSearchView();
      setStatus(`Quota preview ready (${pf.evaluatedCount} videos · ~${pf.estimatedInputTokens.toLocaleString()} tok)`);
    } else {
      autoRun = true;
    }
  } catch (err) {
    setStatus(String(err));
    showToast(String(err), "error");
    void refreshAiUsage(true);
  } finally {
    state.aiBusy = false;
    setSearchBusyUi(false);
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }

  if (autoRun) {
    await executeSearchRank(candidates, query, false, useLocal);
  }
}

export async function triggerSearchThemes() {
  const target = state.searchItems.length >= 2 ? state.searchItems : state.items;
  if (target.length < 2) {
    showToast("Run a search or load at least 2 videos first.", "info");
    return;
  }
  if (state.aiBusy || state.fetching) return;
  await ensureSettingsSynced();

  const useLocal = state.searchMode === "local";
  if (!useLocal && !isAiConfigured()) {
    showAiNotConfiguredBanner(target, state.searchQuery);
    return;
  }

  state.aiBusy = true;
  setSearchBusyUi(true);
  state.busyCount++;
  syncGlobalProgress();
  let autoRun = false;
  try {
    const pf = await invoke<AiCatalogPreflight>("prepare_ai_themes", {
      items: target,
      forceRefresh: false,
      useLocalMode: useLocal,
    });
    if (pf.status === "cached" && pf.cachedThemes) {
      applySearchThemes(pf.cachedThemes);
    } else if (pf.status === "confirm") {
      state.searchPreflight = pf;
      state.searchPendingItems = target;
      renderSearchView();
    } else {
      autoRun = true;
    }
  } catch (err) {
    showToast(String(err), "error");
  } finally {
    state.aiBusy = false;
    setSearchBusyUi(false);
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
  }

  if (autoRun) {
    await executeSearchThemes(target, false, useLocal);
  }
}

export function openLoadedInSearch() {
  if (state.items.length === 0) {
    showToast("Fetch a channel or playlist in Explorer first.", "info");
    return;
  }
  state.searchItems = state.items;
  state.searchResult = null;
  state.searchMatchMap.clear();
  state.searchThemes = null;
  state.searchActiveTopic = null;
  state.searchSelectedIds.clear();
  state.searchPreflight = null;
  setSearchSource("loaded");
  appBus.switchView("search");
  $<HTMLInputElement>("search-query-input").focus();
}

export function bindSearchEvents() {
  $("search-go-btn").onclick = () => void triggerSearchEngine();
  $("search-query-input").onkeydown = (e) => {
    if (e.key === "Enter") void triggerSearchEngine();
  };
  $("search-clear-input-btn").onclick = () => {
    $<HTMLInputElement>("search-query-input").value = "";
    $<HTMLInputElement>("search-query-input").focus();
  };
  $("search-stop-btn").onclick = async () => {
    await invoke("stop_fetch");
    setStatus("Search cancelled");
    showToast("Search cancelled", "warning");
  };

  $("search-source-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-ssrc]");
    if (!btn?.dataset.ssrc) return;
    setSearchSource(btn.dataset.ssrc as SearchSource);
    if (state.searchSource === "loaded" && state.items.length > 0 && state.searchItems !== state.items) {
      state.searchItems = state.items;
      state.searchResult = null;
      state.searchMatchMap.clear();
      state.searchThemes = null;
      state.searchActiveTopic = null;
      state.searchSelectedIds.clear();
      renderSearchView();
    }
  };

  $("search-mode-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-smode]");
    if (!btn?.dataset.smode) return;
    setSearchMode(btn.dataset.smode as SearchMode);
  };

  $("search-expand-cb").onchange = (e) => {
    state.searchExpandAi = (e.target as HTMLInputElement).checked;
  };
  $("search-limit-select").onchange = (e) => {
    state.searchLimit = Number((e.target as HTMLSelectElement).value) || 30;
  };

  $("search-starter-chips").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-starter-q]");
    if (!btn?.dataset.starterQ) return;
    setSearchSource("youtube");
    void triggerSearchEngine(btn.dataset.starterQ);
  };

  $("search-dur-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-sdur]");
    if (!btn?.dataset.sdur) return;
    state.searchDuration = btn.dataset.sdur as SearchDurationFilter;
    document.querySelectorAll<HTMLButtonElement>("#search-dur-nav .seg-btn").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderSearchView();
  };

  $("search-type-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-stype]");
    if (!btn?.dataset.stype) return;
    state.searchTypeFilter = btn.dataset.stype as "all" | "no-shorts" | "no-live";
    document.querySelectorAll<HTMLButtonElement>("#search-type-nav .seg-btn").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderSearchView();
  };

  $("search-sort-select").onchange = (e) => {
    state.searchSort = (e.target as HTMLSelectElement).value as SearchSort;
    renderSearchView();
  };

  $("search-layout-nav").onclick = (e) => {
    const btn = (e.target as HTMLElement).closest<HTMLButtonElement>("[data-slayout]");
    if (!btn?.dataset.slayout) return;
    state.searchLayout = btn.dataset.slayout as "grid" | "list";
    document.querySelectorAll<HTMLButtonElement>("#search-layout-nav .seg-btn").forEach((b) =>
      b.classList.toggle("active", b === btn)
    );
    renderSearchView();
  };

  $("search-themes-btn").onclick = () => void triggerSearchThemes();

  $("search-toggle-all-btn").onclick = () => {
    state.searchMatchesOnly = !state.searchMatchesOnly;
    renderSearchView();
  };

  $("search-reset-btn").onclick = () => {
    state.searchItems = [];
    state.searchResult = null;
    state.searchMatchMap.clear();
    state.searchThemes = null;
    state.searchActiveTopic = null;
    state.searchSelectedIds.clear();
    state.searchPreflight = null;
    $<HTMLInputElement>("search-query-input").value = "";
    renderSearchView();
    setStatus("Search cleared");
  };

  const sendToExplorer = (itemsToSend: VideoItem[]) => {
    if (itemsToSend.length === 0) return;
    state.items = itemsToSend.map((it, idx) => ({
      ...it,
      index: idx + 1,
      selected: state.searchSelectedIds.has(it.videoId),
    }));
    state.focusedId = state.items[0]?.videoId ?? null;
    appBus.renderExplorer();
    appBus.renderInspector();
    appBus.switchView("explorer");
    showToast(`Loaded ${state.items.length} video(s) into Explorer`, "success");
  };

  $("search-send-exp-btn").onclick = () => sendToExplorer(getFilteredSearchItems());

  $("search-chips-strip").onclick = (e) => {
    const target = e.target as HTMLElement;
    const topicBtn = target.closest<HTMLButtonElement>("[data-stopic]");
    if (topicBtn) {
      state.searchActiveTopic = topicBtn.dataset.stopic || null;
      renderSearchView();
      return;
    }
    const actBtn = target.closest<HTMLButtonElement>("[data-sact]");
    if (actBtn?.dataset.sact === "select-topic" && state.searchActiveTopic && state.searchThemes) {
      const grp = state.searchThemes.themes.find((t) => t.name === state.searchActiveTopic);
      if (grp) {
        for (const vid of grp.videoIds) state.searchSelectedIds.add(vid);
        renderSearchView();
        showToast(`Selected ${grp.videoIds.length} video(s) in "${grp.name}"`, "success");
      }
    }
  };

  // Card grid click delegation
  $("search-grid").onclick = (e) => {
    const target = e.target as HTMLElement;

    const cb = target.closest<HTMLInputElement>("[data-card-check]");
    if (cb?.dataset.cardCheck) {
      const vid = cb.dataset.cardCheck;
      if (cb.checked) state.searchSelectedIds.add(vid);
      else state.searchSelectedIds.delete(vid);
      renderSearchView();
      return;
    }

    const actBtn = target.closest<HTMLButtonElement>("[data-card-act]");
    if (actBtn?.dataset.cardAct && actBtn.dataset.svid) {
      const item = state.searchItems.find((i) => i.videoId === actBtn.dataset.svid) ?? null;
      if (!item) return;
      const act = actBtn.dataset.cardAct;
      if (act === "dl") void appBus.doDownload([item], null, state.preset);
      else if (act === "ai") void appBus.runAiSummary(item);
      else if (act === "tx") void appBus.indexTranscripts([item]);
      else if (act === "fmt") void appBus.openFormatPicker(item);
      else if (act === "open") openUrl(item.url);
      return;
    }

    const toggleTitle = target.closest<HTMLElement>("[data-card-toggle]");
    if (toggleTitle?.dataset.cardToggle) {
      const vid = toggleTitle.dataset.cardToggle;
      if (state.searchSelectedIds.has(vid)) state.searchSelectedIds.delete(vid);
      else state.searchSelectedIds.add(vid);
      renderSearchView();
      return;
    }

    const thumb = target.closest<HTMLElement>("[data-card-open]");
    if (thumb?.dataset.cardOpen && !target.closest(".vcard-check-wrap")) {
      const vid = thumb.dataset.cardOpen;
      if (state.searchSelectedIds.has(vid)) state.searchSelectedIds.delete(vid);
      else state.searchSelectedIds.add(vid);
      renderSearchView();
    }
  };

  attachHoverScrub($("search-grid"), ".vcard-thumb", (thumbEl: HTMLElement) => {
    const vid = thumbEl.dataset.cardOpen || thumbEl.closest<HTMLElement>("[data-svid]")?.dataset.svid;
    if (!vid) return null;
    const item = state.searchItems.find((i) => i.videoId === vid);
    if (!item) return null;
    const baseSrc =
      item.thumbnailUrl ||
      (item.videoId.length === 11 ? `https://i.ytimg.com/vi/${item.videoId}/hqdefault.jpg` : "");
    if (!baseSrc) return null;
    return { videoId: item.videoId, duration: item.duration, baseSrc };
  });

  $("search-grid").ondblclick = (e) => {
    const card = (e.target as HTMLElement).closest<HTMLElement>("[data-svid]");
    if (!card?.dataset.svid) return;
    const item = state.searchItems.find((i) => i.videoId === card.dataset.svid);
    if (item?.url) openUrl(item.url);
  };

  // Bottom sticky selection bar actions
  $("search-preset-select").onchange = (e) => {
    state.preset = (e.target as HTMLSelectElement).value;
    const expPreset = document.getElementById("preset-select") as HTMLSelectElement | null;
    if (expPreset) expPreset.value = state.preset;
  };
  $("search-sel-all-btn").onclick = () => {
    for (const it of getFilteredSearchItems()) state.searchSelectedIds.add(it.videoId);
    renderSearchView();
  };
  $("search-sel-clear-btn").onclick = () => {
    state.searchSelectedIds.clear();
    renderSearchView();
  };
  const getSelectedSearchItems = (): VideoItem[] =>
    state.searchItems.filter((it) => state.searchSelectedIds.has(it.videoId));

  $("search-dl-sel-btn").onclick = () => {
    void appBus.doDownload(getSelectedSearchItems(), null, state.preset);
  };
  $("search-index-tx-btn").onclick = () => {
    const selected = getSelectedSearchItems();
    if (selected.length === 0) {
      showToast("Select one or more videos first.", "info");
      return;
    }
    void appBus.indexTranscripts(selected);
  };
  $("search-export-sel-btn").onclick = () => {
    void appBus.exportItems(getSelectedSearchItems(), "selected video(s)");
  };
  $("search-batch-txt-btn").onclick = () => {
    void appBus.saveBatchSubs(getSelectedSearchItems(), "txt");
  };
  $("search-sel-to-exp-btn").onclick = () => {
    sendToExplorer(getSelectedSearchItems());
  };
}
