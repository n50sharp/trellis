// Live tab for /mission/ page and canvas side panels (T113 step 4, E36-S04 / E36-S09).
// Specification references:
// - specs/009-missions/spec.md design decision 6 (tabs), scenario 4 (canvas first)
// - Replaces the T109 "live" placeholder on surfaces: page, overlord_panel, minion_panel.
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

import { bareMinionId, canvasHref, parseStreamEvent, shouldRefreshForStreamEvent } from "./chat.mjs";
import "./tabs-builtin.mjs";
import { replaceTab as sharedReplaceTab } from "./tabs.mjs";
import { pageEventSource } from "./shared-es.mjs";

const API_BASE = "/mission/api";

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

function defaultNavigate(href) {
  if (typeof window !== "undefined") window.location.assign(href);
}

/**
 * Derive the live pane list for a panel surface.
 * In minion_panel, strictly returns only panes belonging to `minionId`.
 */
export function filterPanelPanes({ board = null, panes = [], surface = "overlord_panel", minionId = "" } = {}) {
  const bare = bareMinionId(minionId);
  const liveByPane = new Map();
  for (const p of Array.isArray(panes) ? panes : []) {
    if (p?.pane_id) liveByPane.set(p.pane_id, p);
  }

  const out = new Map();
  const cols = board?.columns ?? {};
  for (const list of Object.values(cols)) {
    if (!Array.isArray(list)) continue;
    for (const c of list) {
      if (!c?.pane_id) continue;
      const live = liveByPane.get(c.pane_id);
      const minion = bareMinionId(c.minion || live?.node_id || live?.node_name || "");
      out.set(c.pane_id, {
        pane_id: c.pane_id,
        task_id: c.task_id ?? "",
        title: c.title || live?.title || c.pane_id,
        minion,
        node_id: live?.node_id ?? minion,
        node_name: live?.node_name ?? (minion || c.minion || ""),
        app: c.app ?? live?.origin ?? null,
        origin: live?.origin ?? null,
        state: c.state ?? "",
        lease: live?.lease?.state ?? null,
      });
    }
  }

  if (out.size === 0 && Array.isArray(panes)) {
    for (const p of panes) {
      if (!p?.pane_id) continue;
      const minion = bareMinionId(p.node_id || p.node_name || "");
      out.set(p.pane_id, {
        pane_id: p.pane_id,
        task_id: "",
        title: p.title || p.pane_id,
        minion,
        node_id: p.node_id ?? minion,
        node_name: p.node_name ?? minion,
        app: p.origin ?? null,
        origin: p.origin ?? null,
        state: p.lease?.state ?? "active",
        lease: p.lease?.state ?? null,
      });
    }
  }

  let list = [...out.values()];
  if (surface === "minion_panel" && bare) {
    list = list.filter((item) => item.minion === bare || bareMinionId(item.node_id) === bare || bareMinionId(item.node_name) === bare);
  }
  return list.sort((a, b) => a.pane_id.localeCompare(b.pane_id));
}

/** Focus a pane on the canvas: use onFocusPane, else #pane-picker on /canvas/, else navigate to /canvas/?pane=<id>. */
export function focusPaneOnCanvas(pane, opts = {}) {
  if (!pane?.pane_id) return;
  if (typeof opts.onFocusPane === "function") {
    opts.onFocusPane(pane);
    return;
  }
  const picker = opts.doc?.getElementById?.("pane-picker") ?? null;
  if (picker && Array.isArray(picker.children ?? picker.options)) {
    const options = [...(picker.options ?? picker.children ?? [])];
    const wantSuffix = `\0${pane.pane_id}`;
    const match = options.find((o) => o.value === `${pane.node_id}\0${pane.pane_id}` || String(o.value).endsWith(wantSuffix));
    if (match) {
      picker.value = match.value;
      if (typeof picker.dispatchEvent === "function" && typeof Event === "function") {
        picker.dispatchEvent(new Event("change"));
      } else if (typeof picker.dispatch === "function") {
        picker.dispatch("change");
      }
      return;
    }
  }
  const navigate = opts.navigate ?? defaultNavigate;
  navigate(canvasHref(pane.pane_id));
}

function renderPaneList(container, items, opts) {
  const doc = opts.doc ?? container.ownerDocument;
  if (items.length === 0) {
    container.replaceChildren(node(doc, "p", "live-empty", "No active panes."));
    return;
  }
  const cards = items.map((pane) => {
    const btn = node(doc, "button", "card live-pane-item");
    btn.type = "button";
    btn.dataset.paneId = pane.pane_id;
    if (pane.minion) btn.dataset.minion = pane.minion;
    btn.title = "Focus this pane on the canvas";

    const top = node(doc, "div", "live-pane-head");
    top.append(node(doc, "span", "live-pane-title", pane.title || pane.pane_id));
    top.append(node(doc, "span", "live-pane-id", pane.pane_id));
    btn.append(top);

    const meta = node(doc, "div", "live-pane-meta");
    if (pane.node_name || pane.minion) meta.append(node(doc, "span", "live-pane-minion", pane.node_name || pane.minion));
    if (pane.app) meta.append(node(doc, "span", "live-pane-app", pane.app));
    if (pane.state) meta.append(node(doc, "span", "live-pane-state", pane.state));
    if (pane.lease) meta.append(node(doc, "span", "live-pane-lease", `lease: ${pane.lease}`));
    btn.append(meta);

    btn.addEventListener("click", () => focusPaneOnCanvas(pane, opts));
    return btn;
  });
  container.replaceChildren(...cards);
}

/** Render the Live tab for `page`, `overlord_panel`, or `minion_panel`. */
export function renderLive(el, ctx = {}) {
  const doc = el.ownerDocument;
  const surface = ctx.surface ?? "page";

  if (surface === "page") {
    const wrap = node(doc, "div", "live-page");
    const bar = node(doc, "div", "panel-header live-page-bar");
    bar.append(node(doc, "h2", "live-heading", "Live App Canvas"));
    const link = node(doc, "a", "live-open-link", "Open full canvas");
    link.href = ctx.canvasUrl ?? "/canvas/";
    bar.append(link);

    const frame = node(doc, "iframe", "live-canvas-frame");
    frame.setAttribute("src", ctx.canvasUrl ?? "/canvas/");
    frame.src = ctx.canvasUrl ?? "/canvas/";
    frame.title = "App Canvas";
    wrap.append(bar, frame);
    el.replaceChildren(wrap);
    return;
  }

  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const panesUrl = ctx.panesUrl ?? "/api/panes";
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(ctx.EventSource);
  const minionId = bareMinionId(ctx.minionId ?? "");

  const wrap = node(doc, "div", "live-panel");
  const head = node(doc, "div", "panel-header live-panel-head");
  head.append(node(doc, "h2", "live-heading", surface === "minion_panel" ? "My Live Pane" : "Mission Panes"));
  const listEl = node(doc, "div", "live-pane-list");
  wrap.append(head, listEl);
  el.replaceChildren(wrap);

  let board = ctx.board ?? null;
  let panes = Array.isArray(ctx.panes) ? ctx.panes : [];

  const focusOpts = { doc, onFocusPane: ctx.onFocusPane, navigate: ctx.navigate };
  const draw = () => {
    const filtered = filterPanelPanes({ board, panes, surface, minionId });
    renderPaneList(listEl, filtered, focusOpts);
  };

  async function resolveMissionId() {
    if (ctx.missionId) return ctx.missionId;
    if (!doFetch) return "";
    try {
      const r = await doFetch(`${base}/missions`, { headers: { Accept: "application/json" } });
      if (!r.ok) return "";
      const d = await r.json();
      const ms = Array.isArray(d?.missions) ? d.missions : [];
      const active = ms.find((m) => m.state === "running" || m.state === "blocked" || m.state === "judging") ?? ms[0];
      return active?.mission_id ?? "";
    } catch {
      return "";
    }
  }

  async function refresh() {
    if (!doFetch) {
      draw();
      return;
    }
    const missionId = await resolveMissionId();
    const boardUrl = missionId
      ? `${base}/${encodeURIComponent(missionId)}/kanban`
      : minionId
        ? `${base}/kanban?minion=${encodeURIComponent(minionId)}`
        : null;

    await Promise.all([
      boardUrl
        ? doFetch(boardUrl, { headers: { Accept: "application/json" } })
            .then((r) => (r.ok ? r.json() : null))
            .then((b) => {
              if (b) board = b;
            })
            .catch(() => {})
        : Promise.resolve(),
      doFetch(panesUrl, { headers: { Accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (Array.isArray(d?.panes)) panes = d.panes;
        })
        .catch(() => {}),
    ]);
    draw();
  }

  if (ES) {
    const es = new ES(`${base}/stream`);
    es.addEventListener("kanban", (ev) => {
      const data = parseStreamEvent(ev);
      if (shouldRefreshForStreamEvent("kanban", data, ctx.missionId)) {
        board = data;
        draw();
      }
    });
  }

  void refresh();
}

export function registerLiveTab(replace = sharedReplaceTab) {
  replace({ id: "live", render: renderLive });
}

registerLiveTab();
