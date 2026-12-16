// /mission/ kanban board.
// Specification references:
// - specs/009-missions/spec.md design decision 6 (five columns from E31 task state), scenario 4 (one click on a card or a
//   minion name opens that minion's app live on the canvas)
// - specs/009-missions/tasks.md sprint 10 wave 0: GET /mission/api/<id>/kanban, GET /mission/api/kanban?minion=<id>,
//   SSE /mission/api/stream event `kanban`
// - docs/v1.3.0/mission-cards-design.md 8.5: a mission card shows its number, machine, app, gates and what it waits for
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.
// The board renders into its own child of the mount element, so other content already there is kept.
import { pageEventSource } from "./shared-es.mjs";
import { node, navigate as pageNavigate } from "./page-kit.mjs";

export const COLUMNS = [
  ["todo", "To do"],
  ["assigned", "Assigned"],
  ["in_progress", "In progress"],
  ["needs_you", "Needs you"],
  ["done", "Done"],
];

const API_BASE = "/mission/api";

/** The canvas view of a pane (that minion's app, live). */
export function canvasHref(paneId) {
  return `/canvas/?pane=${encodeURIComponent(paneId)}`;
}

/** Anchor of a chat message on the mission page (the chat renders each message with id `msg-<msg_id>`). */
export function chatHref(msgId) {
  return `#msg-${encodeURIComponent(msgId)}`;
}

/** The pane of a minion: its current task's pane, else any of its cards with one. */
function minionPane(board, minion) {
  const cards = COLUMNS.flatMap(([k]) => board.columns?.[k] ?? []).filter((c) => c.minion === minion && c.pane_id);
  const cur = (board.minions ?? []).find((m) => m.minion === minion)?.current_task;
  return (cards.find((c) => c.task_id === cur) ?? cards[cards.length - 1])?.pane_id ?? null;
}

function minionButton(doc, board, minion, navigate) {
  const b = node(doc, "button", "kanban-minion", minion);
  b.type = "button";
  const pane = minionPane(board, minion);
  if (pane) {
    b.title = "Open this minion's app on the canvas";
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      navigate(canvasHref(pane));
    });
  } else {
    b.disabled = true;
  }
  return b;
}

/**
 * Every plan step of the card in the owner's words. By default ONE short line per step (the same line as the plan card in
 * Agent Chat, "Step 2: Zoom to ... (skill: ...)"); the skill or app command with its inputs, the goal, what "done" means and a watch's
 * timing sit in a "Details" element that is closed until the owner opens it. The server writes the words: plan/plan_words.ts
 * planStepDetail. null when the card has no step detail.
 */
export function planSteps(doc, steps) {
  if (!Array.isArray(steps) || steps.length === 0) return null;
  const list = node(doc, "ol", "kanban-plan-steps");
  let n = 0;
  for (const d of steps) {
    if (!d || typeof d.instruction !== "string") continue;
    const li = node(doc, "li", "kanban-plan-step");
    li.dataset.step = String(d.step_no ?? "");
    li.append(node(doc, "p", "kanban-step kanban-plan-step-words", typeof d.line === "string" && d.line ? d.line : `Step ${d.step_no}: ${d.instruction}`));
    if (d.way || d.goal || d.done_when || d.repeats) {
      const more = node(doc, "details", "kanban-plan-step-details");
      more.append(node(doc, "summary", "kanban-plan-step-summary", "Details"));
      if (d.way) more.append(node(doc, "p", "kanban-progress kanban-plan-step-way", d.way));
      if (d.goal) more.append(node(doc, "p", "kanban-progress kanban-plan-step-goal", `Goal: ${d.goal}`));
      if (d.done_when) more.append(node(doc, "p", "kanban-progress kanban-plan-step-done", `Done when: ${d.done_when}`));
      if (d.repeats) more.append(node(doc, "p", "kanban-progress kanban-plan-step-repeats", `Repeats: ${d.repeats}`));
      li.append(more);
    }
    list.append(li);
    n += 1;
  }
  return n > 0 ? list : null;
}

/** A gate's mark and plain words once the card's report is in; a gate with no verdict yet has no mark. */
const GATE_MARKS = {
  yes: ["✓ ", "Done"],
  no: ["✗ ", "Not done"],
  unsure: ["? ", "Not sure"],
};

/** One chip per gate of a mission card; null when the card has none. */
function gateChips(doc, gates) {
  if (!Array.isArray(gates) || gates.length === 0) return null;
  const row = node(doc, "div", "kanban-card-meta kanban-gates");
  for (const g of gates) {
    const [mark, words] = GATE_MARKS[g.met] ?? ["", "Not checked yet"];
    const chip = node(doc, "span", "kanban-badge kanban-gate", `${mark}${g.says}`);
    chip.title = words;
    row.append(chip);
  }
  return row;
}

function waitsLine(cards) {
  if (cards.length === 1) return `waits for card ${cards[0]}`;
  return `waits for cards ${cards.slice(0, -1).join(", ")} and ${cards[cards.length - 1]}`;
}

function renderCard(doc, board, card, column, navigate) {
  const el = node(doc, "article", "card kanban-card");
  el.dataset.taskId = card.task_id;
  el.dataset.state = card.state;
  el.append(node(doc, "div", "kanban-card-title", card.title || card.task_id));

  const meta = node(doc, "div", "kanban-card-meta");
  if (card.card_no) meta.append(node(doc, "span", "kanban-card-no", `Card ${card.card_no} of ${card.cards}`));
  if (card.minion) meta.append(minionButton(doc, board, card.minion, navigate));
  else if (card.card_no) meta.append(node(doc, "span", "kanban-machine", "any machine"));
  if (card.app) meta.append(node(doc, "span", "kanban-app", card.app));
  // A task stopped on a cap says so in plain words (the line sits under the meta row); no line: today's "blocked: reason".
  const plainBlock = typeof card.block_detail === "string" && card.block_detail !== "" ? card.block_detail : "";
  meta.append(node(doc, "span", "kanban-state", card.block_reason && !plainBlock ? `${card.state}: ${card.block_reason}` : card.state));
  if (card.degraded) meta.append(node(doc, "span", "kanban-badge kanban-degraded", "degraded"));
  el.append(meta);
  const gates = gateChips(doc, card.gates);
  if (gates) el.append(gates);
  if (column === "todo" && card.waits_for?.length) el.append(node(doc, "p", "kanban-progress kanban-waits", waitsLine(card.waits_for)));

  if (plainBlock) el.append(node(doc, "p", "kanban-progress kanban-block", plainBlock));
  if (card.progress) el.append(node(doc, "p", "kanban-progress", card.progress));
  if (card.last_step) el.append(node(doc, "p", "kanban-step", card.last_step));
  const plan = planSteps(doc, card.steps);
  if (plan) el.append(plan);

  if (column === "needs_you" && card.msg_id) {
    const a = node(doc, "a", "kanban-chat-link", "Open in chat");
    a.href = chatHref(card.msg_id);
    a.addEventListener("click", (ev) => ev.stopPropagation());
    el.append(a);
  }

  if (card.pane_id) {
    el.classList.add("kanban-card-live");
    el.tabIndex = 0;
    el.setAttribute("role", "link");
    el.title = "Open the app on the canvas";
    const go = () => navigate(canvasHref(card.pane_id));
    el.addEventListener("click", go);
    el.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") go();
    });
  }
  return el;
}

function blobUrl(ref, opts) {
  return opts?.blobHref ? opts.blobHref(ref) : `/mission/api/blobs/${encodeURIComponent(ref)}`;
}

function renderReportCard(doc, report, opts) {
  const card = node(doc, "article", "card kanban-report-card");
  card.dataset.missionId = report.mission_id || "";
  card.dataset.state = report.state || "";

  const head = node(doc, "header", "kanban-report-head");
  head.append(
    node(doc, "h3", "kanban-report-title", "Mission report"),
    node(doc, "span", `status-pill state-${report.state || "done"}`, report.state || "done"),
    node(doc, "span", `kanban-report-verdict ${report.met ? "met" : "unmet"}`, report.verdict || ""),
  );
  card.append(head);

  if (report.objective) {
    const obj = node(doc, "p", "kanban-report-objective");
    obj.append(node(doc, "strong", "", "Objective: "), report.objective);
    card.append(obj);
  }

  if (Array.isArray(report.steps) && report.steps.length > 0) {
    const list = node(doc, "ol", "kanban-report-steps");
    for (const s of report.steps) {
      const li = node(doc, "li", "kanban-report-step");
      const status = s.skipped ? "skipped" : s.confirmed ? "confirmed" : "not confirmed";
      li.append(node(doc, "span", "kanban-report-step-line", `${s.step}. ${s.instruction} — way: ${s.way}, ${status}${s.evidence ? ` (${s.evidence})` : ""}`));
      if (Array.isArray(s.targets) && s.targets.length > 0) {
        const ul = node(doc, "ul", "kanban-report-targets");
        for (const t of s.targets) {
          ul.append(node(doc, "li", "kanban-report-target", `${t.target} (${t.from} to ${t.to}): ${t.summary}`));
        }
        li.append(ul);
      }
      list.append(li);
    }
    card.append(list);
  }

  if (Array.isArray(report.pictures) && report.pictures.length > 0) {
    const pics = node(doc, "div", "kanban-report-pictures");
    for (const p of report.pictures) {
      const fig = node(doc, "figure", "kanban-report-figure");
      const img = node(doc, "img", "kanban-report-img");
      img.src = blobUrl(p.ref, opts);
      img.alt = p.label || p.why || "Mission picture";
      fig.append(img, node(doc, "figcaption", "kanban-report-caption", p.label || p.ref));
      pics.append(fig);
    }
    card.append(pics);
  }
  return card;
}

/** Render a board ({columns, minions, report?}) into el, replacing only el's own children. */
export function renderBoard(el, board, opts = {}) {
  const doc = opts.doc ?? el.ownerDocument;
  const navigate = opts.navigate ?? pageNavigate;
  const strip = node(doc, "div", "kanban-minions");
  for (const m of board.minions ?? []) {
    const chip = node(doc, "span", `kanban-minion-chip ${m.online ? "online" : "offline"}`);
    chip.append(minionButton(doc, board, m.minion, navigate));
    chip.append(node(doc, "span", "kanban-minion-status", m.online ? "online" : "offline"));
    if (m.current_task) chip.append(node(doc, "span", "kanban-minion-task", m.current_task));
    strip.append(chip);
  }
  const cols = node(doc, "div", "kanban-columns");
  for (const [key, label] of COLUMNS) {
    const cards = board.columns?.[key] ?? [];
    const col = node(doc, "section", `kanban-col kanban-col-${key}`);
    col.dataset.column = key;
    const head = node(doc, "header", "kanban-col-head");
    head.append(node(doc, "span", "kanban-col-label", label), node(doc, "span", "kanban-count", String(cards.length)));
    col.append(head);
    for (const c of cards) col.append(renderCard(doc, board, c, key, navigate));
    cols.append(col);
  }
  if (board.report) {
    el.replaceChildren(strip, renderReportCard(doc, board.report, opts), cols);
  } else {
    el.replaceChildren(strip, cols);
  }
}

/**
 * Mount the live board: fetch it, then follow the SSE stream.
 * ctx = {missionId?, minionId?, apiBase?, fetch?, EventSource?, navigate?}; missionId wins over minionId.
 * Returns {refresh(), close(), board()}.
 */
export function mountKanban(el, ctx = {}) {
  const doc = el.ownerDocument;
  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(ctx.EventSource);
  const opts = { doc, navigate: ctx.navigate };
  let host = el.querySelector?.(".kanban-board") ?? null;
  if (!host) {
    host = node(doc, "div", "kanban-board");
    el.append(host);
  }
  el.dataset.kanbanMounted = "1";
  let current = { columns: {}, minions: [] };
  const url = ctx.missionId
    ? `${base}/${encodeURIComponent(ctx.missionId)}/kanban`
    : ctx.minionId
      ? `${base}/kanban?minion=${encodeURIComponent(ctx.minionId)}`
      : null;

  const show = (b) => {
    current = b;
    renderBoard(host, b, opts);
  };
  const fail = (err) => {
    host.replaceChildren(node(doc, "p", "kanban-error", `Board unavailable: ${err?.message ?? err}`));
  };
  async function refresh() {
    if (!url) {
      host.replaceChildren(node(doc, "p", "kanban-empty", "No mission selected."));
      return;
    }
    if (!doFetch) return;
    try {
      const res = await doFetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      show(await res.json());
    } catch (err) {
      fail(err);
    }
  }

  let es = null;
  if (ES && url) {
    es = new ES(`${base}/stream`);
    es.addEventListener("kanban", (ev) => {
      let data;
      try {
        data = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (ctx.missionId) {
        if (data.mission_id === ctx.missionId) show(data);
      } else {
        void refresh(); // a minion's cards span missions: refetch its filtered board
      }
    });
  }
  const ready = refresh();
  return {
    ready,
    refresh,
    board: () => current,
    close() {
      es?.close?.();
    },
  };
}

function missionFromLocation(loc) {
  const q = new URLSearchParams(loc.search || "").get("mission");
  if (q) return q;
  const m = /^\/mission\/([^/]+)\/?$/.exec(loc.pathname || "");
  return m && m[1] !== "static" && m[1] !== "api" && !m[1].includes(".") ? decodeURIComponent(m[1]) : "";
}

// On the /mission/ page: mount into #kanban unless a tab already did.
if (typeof document !== "undefined" && typeof window !== "undefined") {
  const el = document.getElementById("kanban");
  if (el && !el.dataset.kanbanMounted) mountKanban(el, { missionId: missionFromLocation(window.location) });
}
