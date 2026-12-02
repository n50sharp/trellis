// Findings tab for /mission/ page and overlord side panel (T113 step 4, E36-S03 / E36-S04).
// Specification references:
// - specs/009-missions/spec.md design decision 6 (tabs), scenario 3 (findings timeline with evidence refs)
// - Replaces the T109 "findings" placeholder on surfaces: page, overlord_panel.
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

import {
  bareMinionId,
  canvasHref,
  extractBoardContext,
  parseStreamEvent,
  shouldRefreshForStreamEvent,
} from "./chat.mjs";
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

/** Return only messages with type === "finding", ordered newest first. */
export function selectFindings(messages) {
  const list = (Array.isArray(messages) ? messages : [])
    .map((m, idx) => ({ m, idx }))
    .filter(({ m }) => m?.type === "finding");
  list.sort((a, b) => {
    const sa = typeof a.m.seq === "number" ? a.m.seq : null;
    const sb = typeof b.m.seq === "number" ? b.m.seq : null;
    if (sa !== null && sb !== null && sa !== sb) return sb - sa;
    const ta = a.m.at ? Date.parse(a.m.at) : NaN;
    const tb = b.m.at ? Date.parse(b.m.at) : NaN;
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
    return b.idx - a.idx;
  });
  return list.map((x) => x.m);
}

export function evidenceHref(ref, opts = {}) {
  if (typeof opts.blobHref === "function") return opts.blobHref(ref);
  return `/mission/api/blobs/${encodeURIComponent(ref)}`;
}

/** Render finding cards into `container` via textContent only. */
export function renderFindingsList(container, findings, opts = {}) {
  const doc = opts.doc ?? container.ownerDocument;
  const boardCtx = opts.boardCtx ?? { taskPanes: new Map(), minionPanes: new Map() };
  const navigate = opts.navigate ?? defaultNavigate;
  const openPane =
    opts.openPane ??
    ((paneId) => {
      navigate(canvasHref(paneId));
    });

  if (!Array.isArray(findings) || findings.length === 0) {
    container.replaceChildren(node(doc, "p", "findings-empty", opts.emptyText ?? "No findings yet."));
    return;
  }

  const cards = findings.map((f) => {
    const card = node(doc, "article", "card finding-item");
    if (f.msg_id) card.dataset.msgId = f.msg_id;
    card.dataset.type = "finding";

    const head = node(doc, "header", "finding-head");
    const who = f.from || "minion";
    const mPane = boardCtx.minionPanes.get(bareMinionId(who));
    if (mPane) {
      const mBtn = node(doc, "button", "chat-link finding-minion", who);
      mBtn.type = "button";
      mBtn.addEventListener("click", () => openPane(mPane));
      head.append(mBtn);
    } else {
      head.append(node(doc, "span", "finding-minion", who));
    }

    const taskId = f.refs?.task_id;
    if (taskId) {
      const tPane = boardCtx.taskPanes.get(taskId);
      if (tPane) {
        const tBtn = node(doc, "button", "chat-link finding-task", `task ${taskId}`);
        tBtn.type = "button";
        tBtn.addEventListener("click", () => openPane(tPane));
        head.append(tBtn);
      } else {
        head.append(node(doc, "span", "finding-task", `task ${taskId}`));
      }
    }

    if (f.refs?.finding_id) {
      head.append(node(doc, "span", "finding-id", f.refs.finding_id));
    }
    if (f.at) {
      head.append(node(doc, "span", "finding-time", String(f.at)));
    }
    card.append(head);

    card.append(node(doc, "p", "finding-text", f.text ?? ""));

    const evidence = Array.isArray(f.evidence_refs)
      ? f.evidence_refs
      : Array.isArray(f.refs?.evidence_refs)
        ? f.refs.evidence_refs
        : [];
    if (evidence.length > 0) {
      const evList = node(doc, "div", "finding-evidence");
      for (const ref of evidence) {
        const a = node(doc, "a", "finding-evidence-link", ref);
        a.href = evidenceHref(ref, opts);
        evList.append(a);
      }
      card.append(evList);
    }
    return card;
  });

  container.replaceChildren(...cards);
}

/** Render the Findings tab for `page` or `overlord_panel`. */
export function renderFindings(el, ctx = {}) {
  const doc = el.ownerDocument;
  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(ctx.EventSource);
  const navigate = ctx.navigate ?? defaultNavigate;

  const wrap = node(doc, "div", "findings-panel");
  const head = node(doc, "div", "panel-header findings-head-bar");
  head.append(node(doc, "h2", "findings-heading", "Findings"));
  const countPill = node(doc, "span", "count-pill findings-count", "0");
  head.append(countPill);
  const listEl = node(doc, "div", "findings-list");
  wrap.append(head, listEl);
  el.replaceChildren(wrap);

  let boardCtx = extractBoardContext(ctx.board);
  let items = [];

  const openPane = (paneId) => {
    if (typeof ctx.onFocusPane === "function") ctx.onFocusPane({ pane_id: paneId });
    else navigate(canvasHref(paneId));
  };

  function draw(emptyText) {
    const filtered = selectFindings(items);
    countPill.textContent = String(filtered.length);
    renderFindingsList(listEl, filtered, {
      doc,
      boardCtx,
      navigate,
      openPane,
      blobHref: ctx.blobHref,
      emptyText,
    });
  }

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
      draw("No findings yet.");
      return;
    }
    const missionId = await resolveMissionId();
    if (!missionId) {
      items = [];
      draw("No mission selected.");
      return;
    }
    try {
      const [chatRes, kanbanRes] = await Promise.all([
        doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, { headers: { Accept: "application/json" } }),
        boardCtx.tasks.length === 0
          ? doFetch(`${base}/${encodeURIComponent(missionId)}/kanban`, { headers: { Accept: "application/json" } }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (kanbanRes && kanbanRes.ok) {
        boardCtx = extractBoardContext(await kanbanRes.json());
      }
      if (!chatRes.ok) throw new Error(`HTTP ${chatRes.status}`);
      const msgs = await chatRes.json();
      items = Array.isArray(msgs) ? msgs : [];
      draw("No findings yet.");
    } catch (err) {
      listEl.replaceChildren(node(doc, "p", "findings-error", `Findings unavailable: ${err?.message ?? err}`));
    }
  }

  if (ES) {
    const es = new ES(`${base}/stream`);
    es.addEventListener("chat", (ev) => {
      const data = parseStreamEvent(ev);
      if (shouldRefreshForStreamEvent("chat", data, ctx.missionId)) void refresh();
    });
    es.addEventListener("kanban", (ev) => {
      const data = parseStreamEvent(ev);
      if (shouldRefreshForStreamEvent("kanban", data, ctx.missionId)) {
        boardCtx = extractBoardContext(data);
        draw("No findings yet.");
      }
    });
  }

  void refresh();
}

export function registerFindingsTab(replace = sharedReplaceTab) {
  replace({ id: "findings", render: renderFindings });
}

registerFindingsTab();
