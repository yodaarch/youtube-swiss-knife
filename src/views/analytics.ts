import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { $, esc, fmtDuration, showToast, state } from "../state";
import type { AnalyticsSummary } from "../types";

export function renderAnalyticsViewShell(): string {
  return `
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
  `;
}

export async function renderAnalytics() {
  const sourceItems = state.items.length > 0 ? state.items : state.searchItems;
  if (sourceItems.length === 0) {
    $("kpi-a-count").textContent = "0";
    $("kpi-a-count-sub").textContent = "No videos loaded";
    $("kpi-a-views").textContent = "0";
    $("kpi-a-avg").textContent = "—";
    $("kpi-a-med").textContent = "Median: —";
    $("kpi-a-time").textContent = "0:00";
    $("kpi-a-avgdur").textContent = "Avg length: —";
    $("analytics-keywords").innerHTML = `<div style="text-align:center;padding:36px;color:var(--text-muted)">Run a Search or fetch a channel/playlist in Explorer to view keyword trends &amp; view stats.</div>`;
    $("analytics-top-tbody").innerHTML = "";
    return;
  }

  try {
    const res = await invoke<AnalyticsSummary>("compute_analytics", { items: sourceItems });
    state.analytics = res;
    $("kpi-a-count").textContent = res.count.toLocaleString();
    $("kpi-a-count-sub").textContent =
      state.items.length > 0
        ? `${state.visible.length.toLocaleString()} matching Explorer filter`
        : `From Search Engine results`;
    $("kpi-a-views").textContent = res.totalViews.toLocaleString();
    $("kpi-a-avg").textContent =
      res.averageViews !== null ? Math.round(res.averageViews).toLocaleString() : "—";
    $("kpi-a-med").textContent = `Median: ${
      res.medianViews !== null ? Math.round(res.medianViews).toLocaleString() : "—"
    }`;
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

    const top = [...sourceItems].sort((a, b) => (b.views ?? -1) - (a.views ?? -1)).slice(0, 15);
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

export function bindAnalyticsEvents() {
  $("analytics-top-tbody").ondblclick = (e) => {
    const url = (e.target as HTMLElement).closest<HTMLTableRowElement>("tr")?.dataset.topUrl;
    if (url) openUrl(url);
  };
}
