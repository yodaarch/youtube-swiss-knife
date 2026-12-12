import { invoke } from "@tauri-apps/api/core";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
  $,
  appBus,
  ensureSettingsSynced,
  esc,
  fmtClock,
  fmtDuration,
  setStatus,
  showToast,
  state,
  syncGlobalProgress,
  ytThumb,
} from "../state";
import type {
  FetchResponse,
  TranscriptDoc,
  TranscriptIndexEntry,
  TranscriptIndexReport,
  TranscriptSearchResponse,
  VideoItem,
} from "../types";

// ===== Module-local UI state =====
let showUrlIndexer = false;
let urlFetching = false;
let mgrFilter = "";
const mgrSelectedIds = new Set<string>();
let activeDoc: TranscriptDoc | null = null;
let viewerFilter = "";
let viewerSeq = 0;

// ===== Accent-folding & raw-offset safe highlighting (mirrors src-tauri/src/transcripts.rs) =====

const FOLD_MAP: Record<string, string> = {
  "à": "a",
  "á": "a",
  "â": "a",
  "ã": "a",
  "ä": "a",
  "å": "a",
  "ç": "c",
  "è": "e",
  "é": "e",
  "ê": "e",
  "ë": "e",
  "ì": "i",
  "í": "i",
  "î": "i",
  "ï": "i",
  "ñ": "n",
  "ò": "o",
  "ó": "o",
  "ô": "o",
  "õ": "o",
  "ö": "o",
  "ù": "u",
  "ú": "u",
  "û": "u",
  "ü": "u",
  "ý": "y",
  "ÿ": "y",
  "أ": "ا",
  "إ": "ا",
  "آ": "ا",
  "ى": "ي",
  "ة": "ه",
};

function isSkippableMark(ch: string): boolean {
  const cp = ch.codePointAt(0) ?? 0;
  return (
    (cp >= 0x0300 && cp <= 0x036f) || // Latin combining diacritics
    (cp >= 0x064b && cp <= 0x065f) || // Arabic harakat
    cp === 0x0670 ||
    cp === 0x0640 // Arabic tatweel
  );
}

function isAlnumChar(ch: string): boolean {
  return /[\p{L}\p{N}]/u.test(ch);
}

interface NormChar {
  ch: string;
  rawStart: number;
  rawEnd: number;
}

function buildNormalizedMap(raw: string): { norm: string; chars: NormChar[] } {
  const chars: NormChar[] = [];
  let norm = "";
  let offset = 0;

  for (const cpStr of raw) {
    const rawStart = offset;
    const rawEnd = offset + cpStr.length;
    offset = rawEnd;

    if (isSkippableMark(cpStr)) {
      // Extend the previous normalized character's rawEnd so combining marks stay attached to their base char
      if (chars.length > 0 && chars[chars.length - 1].ch !== " ") {
        chars[chars.length - 1].rawEnd = rawEnd;
      }
      continue;
    }

    const lowered = cpStr.toLowerCase();
    for (const lc of lowered) {
      if (isSkippableMark(lc)) continue;
      const folded = FOLD_MAP[lc] ?? lc;
      if (isAlnumChar(folded)) {
        norm += folded;
        chars.push({ ch: folded, rawStart, rawEnd });
      } else if (norm.length > 0 && !norm.endsWith(" ")) {
        norm += " ";
        chars.push({ ch: " ", rawStart, rawEnd });
      }
    }
  }

  return { norm, chars };
}

function normalizeQuery(text: string): string {
  return buildNormalizedMap(text).norm.trim();
}

function findWordStartMatches(hay: string, needle: string): number[] {
  if (!needle) return [];
  const hits: number[] = [];
  let pos = 0;
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos);
    if (idx === -1) break;
    if (idx === 0 || hay[idx - 1] === " ") {
      hits.push(idx);
    }
    pos = idx + 1;
  }
  return hits;
}

/**
 * Highlights query matches against the raw (unescaped) string using accent-folded,
 * case-insensitive word-start matching, mapping matched positions back to raw UTF-16
 * offsets and calling `esc()` on each slice *after* splitting so HTML entities are never corrupted.
 */
function highlightSnippet(rawText: string, query: string): string {
  const raw = String(rawText ?? "");
  if (!raw) return "";

  const phrase = normalizeQuery(query);
  if (!phrase) return esc(raw);

  const tokens = phrase.split(" ").filter(Boolean);
  if (tokens.length === 0) return esc(raw);

  const { norm, chars } = buildNormalizedMap(raw);
  if (!norm || chars.length === 0) return esc(raw);

  const rawSpans: Array<[number, number]> = [];
  const addNormSpan = (startIdx: number, len: number) => {
    const endIdx = startIdx + len - 1;
    if (startIdx < 0 || endIdx >= chars.length || endIdx < startIdx) return;
    const rawStart = chars[startIdx].rawStart;
    const rawEnd = chars[endIdx].rawEnd;
    if (rawEnd > rawStart) rawSpans.push([rawStart, rawEnd]);
  };

  if (tokens.length > 1) {
    for (const pos of findWordStartMatches(norm, phrase)) {
      addNormSpan(pos, phrase.length);
    }
  }
  for (const tok of tokens) {
    for (const pos of findWordStartMatches(norm, tok)) {
      addNormSpan(pos, tok.length);
    }
  }

  if (rawSpans.length === 0) return esc(raw);

  rawSpans.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const [s, e] of rawSpans) {
    const prev = merged[merged.length - 1];
    if (prev && s <= prev[1]) {
      prev[1] = Math.max(prev[1], e);
    } else {
      merged.push([s, e]);
    }
  }

  let html = "";
  let cursor = 0;
  for (const [s, e] of merged) {
    if (s > cursor) html += esc(raw.slice(cursor, s));
    html += `<mark>${esc(raw.slice(s, e))}</mark>`;
    cursor = e;
  }
  if (cursor < raw.length) html += esc(raw.slice(cursor));
  return html;
}

// ===== Helpers =====

function openAtTimestamp(videoId: string, url: string, startSeconds: number): void {
  const secs = Number.isFinite(startSeconds) ? Math.max(0, Math.floor(startSeconds)) : 0;
  let targetUrl = `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}&t=${secs}s`;
  try {
    const u = new URL(url);
    if (u.protocol === "http:" || u.protocol === "https:") {
      u.searchParams.delete("t");
      u.searchParams.set("t", `${secs}s`);
      targetUrl = u.toString();
    }
  } catch {
    // fallback to canonical watch URL above
  }
  void openUrl(targetUrl);
}

function videoItemFromEntry(entry: TranscriptIndexEntry): VideoItem {
  return {
    index: 1,
    videoId: entry.videoId,
    title: entry.title,
    url: entry.url,
    channel: entry.channel,
    views: null,
    likes: null,
    duration: entry.duration,
    uploadDate: null,
    filesizeApprox: null,
    thumbnailUrl: entry.thumbnailUrl,
    description: null,
    mediaType: "video",
  };
}

function fmtIndexedDate(iso: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function parseUrlLines(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\r\n\s]+/)) {
    const trimmed = part.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

// ===== Shell Rendering =====

export function renderTranscriptsViewShell(): string {
  return `
    <div class="card tx-hero">
      <div class="tx-hero-head">
        <div>
          <div class="search-hero-title">💬 Search Inside Transcripts</div>
          <div class="search-hero-sub">Find the exact spoken moment across your locally indexed video subtitles — 100% offline search with 0 AI tokens.</div>
        </div>
        <div class="dock-group">
          <span id="tx-index-pill" class="tx-index-pill">0 videos indexed</span>
        </div>
      </div>

      <div class="search-bar-main">
        <div class="input-wrap">
          <input id="tx-query-input" class="input input-hero" type="text" placeholder="Search a spoken phrase, topic, or quote (e.g. 'memory safety')…" />
          <button id="tx-clear-input-btn" class="clear-input-btn" type="button" title="Clear">✕</button>
        </div>
        <button id="tx-search-btn" class="btn btn-primary btn-hero" type="button">🔍 Search</button>
      </div>

      <div class="search-controls-row">
        <div class="dock-group">
          <button id="tx-toggle-urls-btn" class="btn btn-sm" type="button">➕ Index URL(s)…</button>
          <button id="tx-toggle-mgr-btn" class="btn btn-sm" type="button">🗂 Manage Index (0)</button>
        </div>
        <div class="dock-group">
          <button id="tx-refresh-btn" class="btn btn-ghost btn-sm" type="button" title="Refresh transcript index">↻ Refresh</button>
        </div>
      </div>

      <div id="tx-urls-bar" class="tx-urls-bar hidden">
        <textarea id="tx-urls-input" class="input tx-urls-textarea" rows="3" placeholder="Paste one or more YouTube video, playlist, or channel URLs (one per line or space-separated)…"></textarea>
        <div class="dock-group" style="justify-content:flex-end">
          <span style="font-size:11.5px;color:var(--text-muted);margin-inline-end:auto">Up to 50 videos per URL · Uses yt-dlp subtitles (0 AI tokens)</span>
          <button id="tx-urls-close-btn" class="btn btn-ghost btn-sm" type="button">Cancel</button>
          <button id="tx-urls-go-btn" class="btn btn-primary btn-sm" type="button">⬇ Fetch &amp; Index</button>
        </div>
      </div>
    </div>

    <div id="tx-progress-banner" class="card tx-progress-banner hidden"></div>

    <div id="tx-manager-panel" class="card tx-manager-panel hidden"></div>

    <div id="tx-results-summary" class="tx-results-summary hidden"></div>

    <div id="tx-results-scroll" class="tx-results-scroll"></div>
  `;
}

export function renderTranscriptViewerModalShell(): string {
  return `
    <div id="tx-viewer-backdrop" class="backdrop">
      <div class="modal tx-viewer-modal">
        <div class="modal-header">
          <div style="min-width:0;flex:1">
            <div id="tx-viewer-title" class="modal-title" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">Transcript Viewer</div>
            <div id="tx-viewer-meta" style="font-size:11.5px;color:var(--text-muted);margin-top:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap"></div>
          </div>
          <div class="dock-group">
            <button id="tx-viewer-open-btn" class="btn btn-sm" type="button">↗ Open Video</button>
            <button id="tx-viewer-copy-btn" class="btn btn-sm" type="button">Copy All</button>
            <button id="tx-viewer-save-btn" class="btn btn-primary btn-sm" type="button">Save .txt</button>
            <button id="tx-viewer-close-btn" class="btn btn-sm" type="button">✕</button>
          </div>
        </div>
        <div class="tx-viewer-toolbar">
          <div class="input-wrap">
            <input id="tx-viewer-filter" class="input input-sm" type="text" placeholder="Filter within this transcript…" />
            <button id="tx-viewer-filter-clear" class="clear-input-btn" type="button" title="Clear filter">✕</button>
          </div>
          <span id="tx-viewer-filter-count" style="font-size:11.5px;color:var(--text-muted);white-space:nowrap"></span>
        </div>
        <div id="tx-viewer-body" class="modal-body tx-viewer-body"></div>
      </div>
    </div>
  `;
}

// ===== Sub-renders =====

function renderProgressBanner(): void {
  const banner = document.getElementById("tx-progress-banner");
  if (!banner) return;
  const prog = state.txProgress;
  if (!prog) {
    banner.classList.add("hidden");
    banner.innerHTML = "";
    return;
  }
  const pct = prog.total > 0 ? Math.min(100, Math.round((prog.done / prog.total) * 100)) : 0;
  banner.classList.remove("hidden");
  banner.innerHTML = `
    <div class="tx-progress-row">
      <div style="min-width:0;flex:1">
        <div style="font-weight:700;font-size:12.5px">
          Indexing transcripts: ${prog.done} / ${prog.total}
          <span style="color:var(--success);margin-inline-start:8px">${prog.indexed} indexed</span>
          ${prog.failed > 0 ? `<span style="color:var(--danger);margin-inline-start:8px">${prog.failed} failed</span>` : ""}
        </div>
        <div style="font-size:11.5px;color:var(--text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:2px">
          ${esc(prog.currentTitle || "Preparing…")}
        </div>
      </div>
      <button id="tx-cancel-index-btn" class="btn btn-danger btn-sm" type="button">Cancel</button>
    </div>
    <div class="tx-progress-track">
      <div class="tx-progress-fill" style="width:${pct}%"></div>
    </div>
  `;
}

function getFilteredManagerEntries(): TranscriptIndexEntry[] {
  const q = mgrFilter.trim().toLowerCase();
  if (!q) return state.txIndex;
  return state.txIndex.filter(
    (e) =>
      e.title.toLowerCase().includes(q) ||
      e.channel.toLowerCase().includes(q) ||
      e.lang.toLowerCase().includes(q) ||
      e.videoId.toLowerCase().includes(q)
  );
}

function renderManagerPanel(): void {
  const panel = document.getElementById("tx-manager-panel");
  if (!panel) return;

  // Prune stale selections
  const validIds = new Set(state.txIndex.map((e) => e.videoId));
  for (const id of [...mgrSelectedIds]) {
    if (!validIds.has(id)) mgrSelectedIds.delete(id);
  }

  if (!state.txShowManager) {
    panel.classList.add("hidden");
    panel.innerHTML = "";
    return;
  }

  const activeId = document.activeElement?.id;
  const activeSelStart =
    activeId === "tx-mgr-filter"
      ? (document.activeElement as HTMLInputElement).selectionStart
      : null;

  panel.classList.remove("hidden");
  const filtered = getFilteredManagerEntries();
  const selCount = mgrSelectedIds.size;

  const rowsHtml =
    filtered.length === 0
      ? `<tr><td colspan="8" style="text-align:center;padding:24px;color:var(--text-muted)">${
          state.txIndex.length === 0
            ? "No transcripts indexed yet."
            : "No indexed videos match your filter."
        }</td></tr>`
      : filtered
          .map((e) => {
            const checked = mgrSelectedIds.has(e.videoId);
            return `<tr data-mgr-vid="${esc(e.videoId)}">
              <td style="width:34px;text-align:center">
                <input type="checkbox" data-mgr-check="${esc(e.videoId)}" ${checked ? "checked" : ""} />
              </td>
              <td>
                <div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(e.title)}">${esc(e.title)}</div>
              </td>
              <td style="color:var(--text-muted)" title="${esc(e.channel || "")}">${esc(e.channel || "—")}</td>
              <td><span class="tx-lang-badge">${esc(e.lang || "sub")}</span></td>
              <td style="text-align:end;font-variant-numeric:tabular-nums">${e.segmentCount.toLocaleString()}</td>
              <td style="text-align:end;font-variant-numeric:tabular-nums">${e.wordCount.toLocaleString()}</td>
              <td style="color:var(--text-muted);white-space:nowrap">${esc(fmtIndexedDate(e.indexedAt))}</td>
              <td style="text-align:end;white-space:nowrap">
                <button class="btn btn-xs" data-mgr-act="read" data-mgr-vid="${esc(e.videoId)}" type="button">Read</button>
                <button class="btn btn-xs" data-mgr-act="reindex" data-mgr-vid="${esc(e.videoId)}" type="button" title="Re-fetch &amp; re-index">↻</button>
                <button class="btn btn-ghost btn-xs" data-mgr-act="delete" data-mgr-vid="${esc(e.videoId)}" type="button" style="color:var(--danger)" title="Remove from index">✕</button>
              </td>
            </tr>`;
          })
          .join("");

  panel.innerHTML = `
    <div class="tx-mgr-bar">
      <div class="input-wrap" style="min-width:170px;max-width:280px">
        <input id="tx-mgr-filter" class="input input-sm" type="text" placeholder="Filter indexed videos…" value="${esc(mgrFilter)}" />
      </div>
      <div class="dock-group" style="margin-inline-start:auto;flex-wrap:wrap">
        <button id="tx-mgr-sel-all-btn" class="btn btn-sm" type="button" ${filtered.length === 0 ? "disabled" : ""}>Select All (${filtered.length})</button>
        <button id="tx-mgr-reindex-btn" class="btn btn-sm" type="button" ${selCount === 0 ? "disabled" : ""}>↻ Re-index Selected (${selCount})</button>
        <button id="tx-mgr-remove-btn" class="btn btn-sm" type="button" ${selCount === 0 ? "disabled" : ""}>🗑 Remove Selected (${selCount})</button>
        <button id="tx-mgr-clear-btn" class="btn btn-danger btn-sm" type="button" ${state.txIndex.length === 0 ? "disabled" : ""}>Clear All</button>
      </div>
    </div>
    <div class="tx-mgr-table-wrap">
      <table class="data-table">
        <thead>
          <tr>
            <th style="width:34px"></th>
            <th>Title</th>
            <th style="width:145px">Channel</th>
            <th style="width:62px">Lang</th>
            <th style="width:66px;text-align:end">Lines</th>
            <th style="width:74px;text-align:end">Words</th>
            <th style="width:98px">Indexed</th>
            <th style="width:138px;text-align:end">Actions</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
    </div>
  `;

  if (activeId === "tx-mgr-filter") {
    const nextInput = document.getElementById("tx-mgr-filter") as HTMLInputElement | null;
    if (nextInput) {
      nextInput.focus();
      if (activeSelStart !== null) nextInput.setSelectionRange(activeSelStart, activeSelStart);
    }
  }
}

function renderResultsArea(): void {
  const summaryEl = document.getElementById("tx-results-summary");
  const scrollEl = document.getElementById("tx-results-scroll");
  if (!summaryEl || !scrollEl) return;

  const res = state.txResult;

  if (state.txIndex.length === 0 && !res) {
    summaryEl.classList.add("hidden");
    summaryEl.innerHTML = "";
    scrollEl.innerHTML = `
      <div class="card tx-empty-card">
        <div style="font-size:28px">💬</div>
        <div style="font-size:15px;font-weight:700">Your local transcript index is empty</div>
        <div style="font-size:12.5px;color:var(--text-muted);max-width:520px;line-height:1.5">
          Index subtitles once from any YouTube video, playlist, or channel — then search spoken phrases instantaneously offline with clickable <code>?t=…s</code> timestamps and zero AI tokens.
        </div>
        <div class="dock-group" style="margin-top:6px;flex-wrap:wrap;justify-content:center">
          <button id="tx-empty-url-btn" class="btn btn-primary btn-sm" type="button">➕ Index URL(s) Now</button>
          <button id="tx-empty-search-btn" class="btn btn-sm" type="button">🔍 Open Search Engine</button>
          <button id="tx-empty-exp-btn" class="btn btn-sm" type="button">📺 Open Explorer</button>
        </div>
      </div>
    `;
    return;
  }

  if (!res) {
    summaryEl.classList.add("hidden");
    summaryEl.innerHTML = "";
    const recent = state.txIndex.slice(0, 12);
    scrollEl.innerHTML = `
      <div class="tx-ready-header">
        <strong>Ready to search ${state.txIndex.length} indexed video(s)</strong>
        <span style="color:var(--text-muted);font-size:12px">Type any phrase above, or click an indexed video to read its full transcript:</span>
      </div>
      <div class="tx-recent-grid">
        ${recent
          .map((e) => {
            const thumb = e.thumbnailUrl || ytThumb(e.videoId, "hq");
            return `<div class="card tx-recent-card" data-tx-read="${esc(e.videoId)}">
              <div class="tx-recent-thumb">
                ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" />` : `<div class="tx-thumb-fallback">💬</div>`}
                ${e.duration !== null ? `<span class="vcard-dur">${esc(fmtDuration(e.duration))}</span>` : ""}
              </div>
              <div class="tx-recent-body">
                <div class="tx-recent-title" title="${esc(e.title)}">${esc(e.title)}</div>
                <div class="tx-recent-meta">${esc(e.channel || "YouTube")} · <span class="tx-lang-badge">${esc(e.lang || "sub")}</span> · ${e.wordCount.toLocaleString()} words</div>
              </div>
            </div>`;
          })
          .join("")}
      </div>
    `;
    return;
  }

  summaryEl.classList.remove("hidden");
  summaryEl.innerHTML = `
    <span>
      <strong>${res.totalHits.toLocaleString()}</strong> match(es) across
      <strong>${res.results.length}</strong> video(s) · searched
      <strong>${res.searchedVideos}</strong> indexed videos in
      <strong>${res.elapsedMs} ms</strong>
    </span>
    <span class="ai-badge cached">⚡ 0 AI tokens</span>
  `;

  if (res.results.length === 0) {
    scrollEl.innerHTML = `
      <div class="card tx-empty-card">
        <div style="font-size:24px">🔎</div>
        <div style="font-size:14px;font-weight:700">No matching moments found for "${esc(res.query)}"</div>
        <div style="font-size:12px;color:var(--text-muted);max-width:460px">
          Try fewer or broader keywords, or index more videos using <strong>Index URL(s)…</strong>, Search Engine, or Explorer.
        </div>
      </div>
    `;
    return;
  }

  scrollEl.innerHTML = `
    <div class="tx-results-list">
      ${res.results
        .map((r) => {
          const thumb = r.thumbnailUrl || ytThumb(r.videoId, "hq");
          const durText = r.duration !== null ? fmtDuration(r.duration) : "";
          const hitsHtml = r.hits
            .map(
              (h) => `
              <div class="tx-hit-row">
                <button
                  class="btn btn-xs tx-time-btn"
                  type="button"
                  data-tx-jump="1"
                  data-tx-vid="${esc(r.videoId)}"
                  data-tx-url="${esc(r.url)}"
                  data-tx-start="${h.start}"
                  title="Open YouTube at ${esc(fmtClock(h.start))}"
                >▶ ${esc(fmtClock(h.start))}</button>
                <span class="tx-match-badge ${h.exact ? "exact" : "near"}">${h.exact ? "Exact" : "Near"}</span>
                <span class="tx-snippet">${highlightSnippet(h.snippet, res.query)}</span>
              </div>
            `
            )
            .join("");

          return `<article class="card tx-result-card" data-tx-vid="${esc(r.videoId)}">
            <div class="tx-result-head">
              <div class="tx-result-thumb">
                ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy" />` : `<div class="tx-thumb-fallback">💬</div>`}
                ${durText ? `<span class="vcard-dur">${esc(durText)}</span>` : ""}
              </div>
              <div class="tx-result-info">
                <div class="tx-result-title" title="${esc(r.title)}">${esc(r.title)}</div>
                <div class="tx-result-meta">
                  <span>${esc(r.channel || "YouTube")}</span>
                  <span class="tx-lang-badge">${esc(r.lang || "sub")}</span>
                  <span class="tx-hits-badge">${r.totalHits} hit${r.totalHits === 1 ? "" : "s"}</span>
                </div>
              </div>
              <div class="dock-group tx-result-actions">
                <button class="btn btn-sm" data-tx-act="read" data-tx-vid="${esc(r.videoId)}" type="button">📄 Full Transcript</button>
                <button class="btn btn-ghost btn-sm" data-tx-act="open" data-tx-url="${esc(r.url)}" type="button">↗ Open Video</button>
              </div>
            </div>
            <div class="tx-hits-list">${hitsHtml}</div>
          </article>`;
        })
        .join("")}
    </div>
  `;
}

export function renderTranscripts(): void {
  if (!document.getElementById("tx-results-scroll")) return;

  const totalWords = state.txIndex.reduce((acc, e) => acc + e.wordCount, 0);
  const pill = document.getElementById("tx-index-pill");
  if (pill) {
    pill.textContent =
      state.txIndex.length === 1
        ? `1 video indexed · ${totalWords.toLocaleString()} words`
        : `${state.txIndex.length} videos indexed · ${totalWords.toLocaleString()} words`;
  }

  const mgrBtn = document.getElementById("tx-toggle-mgr-btn");
  if (mgrBtn) {
    mgrBtn.textContent = `🗂 Manage Index (${state.txIndex.length})`;
    mgrBtn.classList.toggle("active", state.txShowManager);
  }

  const urlsBar = document.getElementById("tx-urls-bar");
  if (urlsBar) urlsBar.classList.toggle("hidden", !showUrlIndexer);

  const searchBtn = document.getElementById("tx-search-btn") as HTMLButtonElement | null;
  if (searchBtn) searchBtn.disabled = state.txSearching;

  const urlsGoBtn = document.getElementById("tx-urls-go-btn") as HTMLButtonElement | null;
  if (urlsGoBtn) urlsGoBtn.disabled = urlFetching || state.txProgress !== null;

  renderProgressBanner();
  renderManagerPanel();
  renderResultsArea();
}

// ===== Full Transcript Viewer Modal =====

function renderViewerSegments(): void {
  const body = document.getElementById("tx-viewer-body");
  const countEl = document.getElementById("tx-viewer-filter-count");
  if (!body || !activeDoc) return;

  const qNorm = normalizeQuery(viewerFilter);
  const tokens = qNorm ? qNorm.split(" ").filter(Boolean) : [];
  const segs =
    tokens.length === 0
      ? activeDoc.segments
      : activeDoc.segments.filter((s) => {
          const segNorm = normalizeQuery(s.text);
          return tokens.every((tok) => segNorm.includes(tok));
        });

  if (countEl) {
    countEl.textContent = qNorm
      ? `${segs.length} / ${activeDoc.segments.length} lines`
      : `${activeDoc.segments.length} lines`;
  }

  if (segs.length === 0) {
    body.innerHTML = `<div style="text-align:center;padding:30px;color:var(--text-muted)">No lines match "${esc(viewerFilter)}".</div>`;
    return;
  }

  body.innerHTML = segs
    .map(
      (s) => `
      <div class="tx-viewer-seg">
        <button
          class="btn btn-xs tx-time-btn"
          type="button"
          data-tx-jump="1"
          data-tx-vid="${esc(activeDoc!.videoId)}"
          data-tx-url="${esc(activeDoc!.url)}"
          data-tx-start="${s.start}"
          title="Open YouTube at ${esc(fmtClock(s.start))}"
        >${esc(fmtClock(s.start))}</button>
        <span class="tx-viewer-text">${viewerFilter.trim() ? highlightSnippet(s.text, viewerFilter) : esc(s.text)}</span>
      </div>
    `
    )
    .join("");
}

async function openTranscriptViewer(videoId: string): Promise<void> {
  const reqId = ++viewerSeq;
  try {
    const doc = await invoke<TranscriptDoc>("get_transcript", { videoId });
    if (reqId !== viewerSeq) return;
    activeDoc = doc;
    viewerFilter = "";
    const filterInput = document.getElementById("tx-viewer-filter") as HTMLInputElement | null;
    if (filterInput) filterInput.value = "";
    const titleEl = document.getElementById("tx-viewer-title");
    if (titleEl) titleEl.textContent = doc.title;
    const metaEl = document.getElementById("tx-viewer-meta");
    if (metaEl) {
      metaEl.textContent = `${doc.channel || "YouTube"} · ${doc.lang || "sub"} · ${doc.segments.length} segments`;
    }
    renderViewerSegments();
    const backdrop = document.getElementById("tx-viewer-backdrop");
    if (backdrop) backdrop.classList.add("open");
  } catch (err) {
    showToast(String(err), "error");
  }
}

// ===== Data & Search Actions =====

export async function refreshTranscriptIndex(): Promise<void> {
  try {
    state.txIndex = await invoke<TranscriptIndexEntry[]>("list_transcript_index");
  } catch (err) {
    showToast(String(err), "error");
  }
  renderTranscripts();
}

async function runTranscriptSearch(queryOverride?: string): Promise<void> {
  const input = document.getElementById("tx-query-input") as HTMLInputElement | null;
  if (queryOverride !== undefined && input) input.value = queryOverride;
  const query = (input ? input.value : state.txQuery).trim();
  state.txQuery = query;

  if (!query) {
    state.txResult = null;
    renderTranscripts();
    return;
  }
  if (state.txIndex.length === 0) {
    try {
      state.txIndex = await invoke<TranscriptIndexEntry[]>("list_transcript_index");
    } catch {
      // handled below
    }
  }
  if (state.txIndex.length === 0) {
    state.txResult = null;
    showToast("Index at least one video first using Index URL(s)…, Search Engine, or Explorer.", "info");
    renderTranscripts();
    return;
  }

  state.txSearching = true;
  renderTranscripts();
  setStatus(`Searching ${state.txIndex.length} indexed transcript(s) for "${query.slice(0, 40)}"…`);
  try {
    const res = await invoke<TranscriptSearchResponse>("search_transcripts", {
      query,
      videoIds: null,
    });
    state.txResult = res;
    setStatus(
      `Found ${res.totalHits} transcript match(es) across ${res.results.length} video(s) in ${res.elapsedMs} ms (0 AI tokens)`
    );
  } catch (err) {
    showToast(String(err), "error");
    setStatus(String(err));
  } finally {
    state.txSearching = false;
    renderTranscripts();
  }
}

export async function indexTranscriptsFlow(items: VideoItem[], force = false): Promise<void> {
  if (state.txProgress !== null) {
    showToast("Transcript indexing is already in progress…", "warning");
    return;
  }
  if (!items || items.length === 0) {
    showToast("No videos selected to index.", "info");
    return;
  }

  await ensureSettingsSynced();

  state.txProgress = {
    done: 0,
    total: items.length,
    indexed: 0,
    failed: 0,
    currentTitle: items[0]?.title || "Starting…",
  };
  syncGlobalProgress();
  renderTranscripts();
  setStatus(`Indexing transcripts for ${items.length} video(s)…`);

  try {
    const report = await invoke<TranscriptIndexReport>("index_transcripts", { items, force });
    await refreshTranscriptIndex();
    if (report.indexed > 0 && state.txQuery.trim()) {
      try {
        state.txResult = await invoke<TranscriptSearchResponse>("search_transcripts", {
          query: state.txQuery.trim(),
          videoIds: null,
        });
      } catch {
        // non-fatal
      }
    }
    const summary = `Indexed ${report.indexed}, skipped ${report.skipped}, failed ${report.failed}${
      report.cancelled ? " (cancelled)" : ""
    }`;
    const level = report.failed > 0 && report.indexed === 0 ? "error" : report.failed > 0 ? "warning" : "success";
    showToast(summary, level);
    setStatus(
      report.errors.length > 0 ? `${summary} — ${report.errors[0]}` : summary
    );
  } catch (err) {
    showToast(String(err), "error");
    setStatus(String(err));
  } finally {
    state.txProgress = null;
    syncGlobalProgress();
    renderTranscripts();
  }
}

export function openTranscriptSearch(query?: string): void {
  appBus.switchView("transcripts");
  const input = document.getElementById("tx-query-input") as HTMLInputElement | null;
  if (query !== undefined) {
    state.txQuery = query;
    if (input) input.value = query;
    if (query.trim()) {
      void runTranscriptSearch(query);
    } else {
      state.txResult = null;
      renderTranscripts();
    }
  }
  input?.focus();
}

async function handleIndexUrls(): Promise<void> {
  if (state.txProgress !== null) {
    showToast("Transcript indexing is already in progress…", "warning");
    return;
  }
  const textarea = document.getElementById("tx-urls-input") as HTMLTextAreaElement | null;
  const urls = parseUrlLines(textarea?.value || "");
  if (urls.length === 0) {
    showToast("Paste at least one YouTube video, playlist, or channel URL.", "info");
    textarea?.focus();
    return;
  }

  await ensureSettingsSynced();
  urlFetching = true;
  state.busyCount++;
  syncGlobalProgress();
  renderTranscripts();

  const seen = new Set<string>();
  const collected: VideoItem[] = [];

  try {
    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      setStatus(`Resolving URL ${i + 1} / ${urls.length}: ${url.slice(0, 60)}…`);
      try {
        const resp = await invoke<FetchResponse>("fetch_videos", {
          url,
          limit: 50,
          deep: false,
          contentTab: "All",
        });
        for (const it of resp.items) {
          if (it.videoId && !seen.has(it.videoId)) {
            seen.add(it.videoId);
            collected.push(it);
          }
        }
      } catch (err) {
        showToast(`Failed to resolve URL (${url.slice(0, 42)}): ${err}`, "warning");
      }
    }
  } finally {
    urlFetching = false;
    state.busyCount = Math.max(0, state.busyCount - 1);
    syncGlobalProgress();
    renderTranscripts();
  }

  if (collected.length === 0) {
    showToast("No videos could be resolved from the provided URL(s).", "warning");
    setStatus("No videos resolved for transcript indexing");
    return;
  }

  if (textarea) textarea.value = "";
  showUrlIndexer = false;
  await indexTranscriptsFlow(collected, false);
}

// ===== Event Wiring =====

export function bindTranscriptsEvents(): void {
  const queryInput = document.getElementById("tx-query-input") as HTMLInputElement | null;
  if (queryInput) {
    queryInput.onkeydown = (e) => {
      if (e.key === "Enter") void runTranscriptSearch();
    };
  }

  const searchBtn = document.getElementById("tx-search-btn");
  if (searchBtn) searchBtn.onclick = () => void runTranscriptSearch();

  const clearInputBtn = document.getElementById("tx-clear-input-btn");
  if (clearInputBtn) {
    clearInputBtn.onclick = () => {
      state.txQuery = "";
      state.txResult = null;
      if (queryInput) {
        queryInput.value = "";
        queryInput.focus();
      }
      renderTranscripts();
    };
  }

  const toggleUrlsBtn = document.getElementById("tx-toggle-urls-btn");
  if (toggleUrlsBtn) {
    toggleUrlsBtn.onclick = () => {
      showUrlIndexer = !showUrlIndexer;
      renderTranscripts();
      if (showUrlIndexer) document.getElementById("tx-urls-input")?.focus();
    };
  }

  const urlsCloseBtn = document.getElementById("tx-urls-close-btn");
  if (urlsCloseBtn) {
    urlsCloseBtn.onclick = () => {
      showUrlIndexer = false;
      renderTranscripts();
    };
  }

  const urlsGoBtn = document.getElementById("tx-urls-go-btn");
  if (urlsGoBtn) urlsGoBtn.onclick = () => void handleIndexUrls();

  const toggleMgrBtn = document.getElementById("tx-toggle-mgr-btn");
  if (toggleMgrBtn) {
    toggleMgrBtn.onclick = () => {
      state.txShowManager = !state.txShowManager;
      renderTranscripts();
    };
  }

  const refreshBtn = document.getElementById("tx-refresh-btn");
  if (refreshBtn) refreshBtn.onclick = () => void refreshTranscriptIndex();

  // Progress banner delegation (Cancel button)
  const progBanner = document.getElementById("tx-progress-banner");
  if (progBanner) {
    progBanner.onclick = (e) => {
      const cancelBtn = (e.target as HTMLElement).closest<HTMLButtonElement>("#tx-cancel-index-btn");
      if (cancelBtn) {
        cancelBtn.disabled = true;
        void invoke("cancel_transcript_index").catch(() => {});
        showToast("Cancelling transcript indexing…", "info");
      }
    };
  }

  // Manager panel delegation
  const mgrPanel = document.getElementById("tx-manager-panel");
  if (mgrPanel) {
    mgrPanel.oninput = (e) => {
      const input = e.target as HTMLElement;
      if (input.id === "tx-mgr-filter") {
        mgrFilter = (input as HTMLInputElement).value;
        const pos = (input as HTMLInputElement).selectionStart;
        renderManagerPanel();
        const nextInput = document.getElementById("tx-mgr-filter") as HTMLInputElement | null;
        if (nextInput) {
          nextInput.focus();
          if (pos !== null) nextInput.setSelectionRange(pos, pos);
        }
      }
    };

    mgrPanel.onchange = (e) => {
      const cb = (e.target as HTMLElement).closest<HTMLInputElement>("[data-mgr-check]");
      if (cb?.dataset.mgrCheck) {
        if (cb.checked) mgrSelectedIds.add(cb.dataset.mgrCheck);
        else mgrSelectedIds.delete(cb.dataset.mgrCheck);
        renderManagerPanel();
      }
    };

    mgrPanel.onclick = async (e) => {
      const target = e.target as HTMLElement;

      if (target.closest("#tx-mgr-sel-all-btn")) {
        const filtered = getFilteredManagerEntries();
        const allSelected = filtered.length > 0 && filtered.every((entry) => mgrSelectedIds.has(entry.videoId));
        if (allSelected) {
          for (const entry of filtered) mgrSelectedIds.delete(entry.videoId);
        } else {
          for (const entry of filtered) mgrSelectedIds.add(entry.videoId);
        }
        renderManagerPanel();
        return;
      }

      if (target.closest("#tx-mgr-reindex-btn")) {
        const items = state.txIndex
          .filter((entry) => mgrSelectedIds.has(entry.videoId))
          .map(videoItemFromEntry);
        await indexTranscriptsFlow(items, true);
        return;
      }

      if (target.closest("#tx-mgr-remove-btn")) {
        const ids = [...mgrSelectedIds];
        if (ids.length === 0) return;
        try {
          const removed = await invoke<number>("remove_transcripts", { videoIds: ids });
          for (const id of ids) mgrSelectedIds.delete(id);
          await refreshTranscriptIndex();
          if (state.txIndex.length === 0) {
            state.txResult = null;
            renderTranscripts();
          } else if (state.txQuery.trim() && state.txResult) {
            await runTranscriptSearch();
          }
          showToast(`Removed ${removed} transcript(s) from index`, "success");
        } catch (err) {
          showToast(String(err), "error");
        }
        return;
      }

      if (target.closest("#tx-mgr-clear-btn")) {
        if (state.txIndex.length === 0) return;
        const ok = window.confirm(
          `Remove all ${state.txIndex.length} indexed transcript(s) from local storage?`
        );
        if (!ok) return;
        try {
          const ids = state.txIndex.map((entry) => entry.videoId);
          const removed = await invoke<number>("remove_transcripts", { videoIds: ids });
          mgrSelectedIds.clear();
          state.txResult = null;
          await refreshTranscriptIndex();
          showToast(`Cleared ${removed} transcript(s)`, "success");
        } catch (err) {
          showToast(String(err), "error");
        }
        return;
      }

      const rowBtn = target.closest<HTMLButtonElement>("[data-mgr-act]");
      if (rowBtn?.dataset.mgrAct && rowBtn.dataset.mgrVid) {
        const vid = rowBtn.dataset.mgrVid;
        const act = rowBtn.dataset.mgrAct;
        if (act === "read") {
          void openTranscriptViewer(vid);
        } else if (act === "reindex") {
          const entry = state.txIndex.find((item) => item.videoId === vid);
          if (entry) void indexTranscriptsFlow([videoItemFromEntry(entry)], true);
        } else if (act === "delete") {
          try {
            await invoke<number>("remove_transcripts", { videoIds: [vid] });
            mgrSelectedIds.delete(vid);
            await refreshTranscriptIndex();
            if (state.txIndex.length === 0) {
              state.txResult = null;
              renderTranscripts();
            } else if (state.txQuery.trim() && state.txResult) {
              await runTranscriptSearch();
            }
            showToast("Transcript removed from index", "success");
          } catch (err) {
            showToast(String(err), "error");
          }
        }
      }
    };
  }

  // Results scroll area delegation
  const resultsScroll = document.getElementById("tx-results-scroll");
  if (resultsScroll) {
    resultsScroll.onclick = (e) => {
      const target = e.target as HTMLElement;

      if (target.closest("#tx-empty-url-btn")) {
        showUrlIndexer = true;
        renderTranscripts();
        document.getElementById("tx-urls-input")?.focus();
        return;
      }
      if (target.closest("#tx-empty-search-btn")) {
        appBus.switchView("search");
        return;
      }
      if (target.closest("#tx-empty-exp-btn")) {
        appBus.switchView("explorer");
        return;
      }

      const jumpBtn = target.closest<HTMLElement>("[data-tx-jump]");
      if (jumpBtn?.dataset.txVid) {
        const start = Number(jumpBtn.dataset.txStart || 0);
        openAtTimestamp(jumpBtn.dataset.txVid, jumpBtn.dataset.txUrl || "", start);
        return;
      }

      const actBtn = target.closest<HTMLButtonElement>("[data-tx-act]");
      if (actBtn?.dataset.txAct) {
        const act = actBtn.dataset.txAct;
        if (act === "read" && actBtn.dataset.txVid) {
          void openTranscriptViewer(actBtn.dataset.txVid);
        } else if (act === "open" && actBtn.dataset.txUrl) {
          void openUrl(actBtn.dataset.txUrl);
        }
        return;
      }

      const recentCard = target.closest<HTMLElement>("[data-tx-read]");
      if (recentCard?.dataset.txRead) {
        void openTranscriptViewer(recentCard.dataset.txRead);
      }
    };
  }

  // Full Transcript Viewer Modal events
  const viewerBackdrop = document.getElementById("tx-viewer-backdrop");
  if (viewerBackdrop) {
    viewerBackdrop.onclick = (e) => {
      if (e.target === viewerBackdrop) viewerBackdrop.classList.remove("open");
    };
  }

  const viewerClose = document.getElementById("tx-viewer-close-btn");
  if (viewerClose) {
    viewerClose.onclick = () => document.getElementById("tx-viewer-backdrop")?.classList.remove("open");
  }

  const viewerOpenBtn = document.getElementById("tx-viewer-open-btn");
  if (viewerOpenBtn) {
    viewerOpenBtn.onclick = () => {
      if (activeDoc?.url) void openUrl(activeDoc.url);
    };
  }

  const viewerCopyBtn = document.getElementById("tx-viewer-copy-btn");
  if (viewerCopyBtn) {
    viewerCopyBtn.onclick = () => {
      if (!activeDoc) return;
      const lines = activeDoc.segments.map((s) => `[${fmtClock(s.start)}] ${s.text}`).join("\n");
      void navigator.clipboard.writeText(lines);
      viewerCopyBtn.textContent = "Copied ✓";
      setTimeout(() => {
        viewerCopyBtn.textContent = "Copy All";
      }, 1500);
    };
  }

  const viewerSaveBtn = document.getElementById("tx-viewer-save-btn");
  if (viewerSaveBtn) {
    viewerSaveBtn.onclick = async () => {
      if (!activeDoc) return;
      const safe = activeDoc.title.replace(/[^a-zA-Z0-9 _-]+/g, "_").slice(0, 70) || "transcript";
      try {
        const dest = await saveDialog({
          defaultPath: `${safe}.txt`,
          filters: [{ name: "Text Transcript", extensions: ["txt"] }],
        });
        if (!dest) return;
        const header = `${activeDoc.title}\n${activeDoc.channel || "YouTube"} · ${activeDoc.url}\n\n`;
        const body = activeDoc.segments.map((s) => `[${fmtClock(s.start)}] ${s.text}`).join("\n");
        await invoke("write_text_file", { path: dest, content: `${header}${body}\n` });
        showToast("Transcript saved as .txt", "success");
      } catch (err) {
        showToast(String(err), "error");
      }
    };
  }

  const viewerFilterInput = document.getElementById("tx-viewer-filter") as HTMLInputElement | null;
  if (viewerFilterInput) {
    viewerFilterInput.oninput = () => {
      viewerFilter = viewerFilterInput.value;
      renderViewerSegments();
    };
  }

  const viewerFilterClear = document.getElementById("tx-viewer-filter-clear");
  if (viewerFilterClear) {
    viewerFilterClear.onclick = () => {
      viewerFilter = "";
      if (viewerFilterInput) {
        viewerFilterInput.value = "";
        viewerFilterInput.focus();
      }
      renderViewerSegments();
    };
  }

  const viewerBody = document.getElementById("tx-viewer-body");
  if (viewerBody) {
    viewerBody.onclick = (e) => {
      const jumpBtn = (e.target as HTMLElement).closest<HTMLElement>("[data-tx-jump]");
      if (jumpBtn?.dataset.txVid) {
        const start = Number(jumpBtn.dataset.txStart || 0);
        openAtTimestamp(jumpBtn.dataset.txVid, jumpBtn.dataset.txUrl || "", start);
      }
    };
  }
}
