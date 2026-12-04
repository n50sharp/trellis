// /mission/ chat view (T113 step 1, E36-S05 / E36-S06).
// Specification references:
// - specs/009-missions/spec.md design decision 6 (typed messages, action buttons, minion/task ref opens canvas),
//   scenarios 4 and 5
// - specs/009-missions/tasks.md O10a (GET/POST /mission/api/<id>/chat, action routes, SSE /mission/api/stream)
// - T112 confirm and override routes for judgement messages
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.
import { pageEventSource } from "./shared-es.mjs";

export const MSG_TYPES = ["text", "instruction", "report", "finding", "alert", "approval", "judgement"];
export const CHAT_ACTION_NAMES = ["approve", "deny", "redirect", "ask", "dismiss"];
export const JUDGEMENT_ACTION_NAMES = ["confirm", "override"];
export const ALL_ACTION_NAMES = [...CHAT_ACTION_NAMES, ...JUDGEMENT_ACTION_NAMES];

const API_BASE = "/mission/api";

export function canvasHref(paneId) {
  return `/canvas/?pane=${encodeURIComponent(paneId)}`;
}

/** Map any chat or judgement action name to its HTTP POST route. */
export function actionRoute(missionId, msgId, action, opts = {}) {
  const base = opts.apiBase ?? API_BASE;
  const mid = encodeURIComponent(missionId);
  const id = encodeURIComponent(msgId);
  if (CHAT_ACTION_NAMES.includes(action)) {
    return `${base}/${mid}/chat/${id}/${encodeURIComponent(action)}`;
  }
  if (action === "confirm") {
    return typeof opts.confirmRoute === "function" ? opts.confirmRoute(missionId, msgId) : `${base}/${mid}/confirm`;
  }
  if (action === "override") {
    return typeof opts.overrideRoute === "function" ? opts.overrideRoute(missionId, msgId) : `${base}/${mid}/override`;
  }
  throw new Error(`unknown chat action: ${action}`);
}

/** Parse an SSE MessageEvent (or raw JSON payload string). Returns null on invalid payloads. */
export function parseStreamEvent(ev) {
  const raw = typeof ev === "string" ? ev : ev?.data;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Whether an SSE event payload applies to the given mission. */
export function shouldRefreshForStreamEvent(eventName, payload, missionId) {
  if (!payload || typeof payload !== "object") return false;
  if (eventName !== "chat" && eventName !== "kanban") return false;
  return !missionId || !payload.mission_id || payload.mission_id === missionId;
}

export function bareMinionId(minion) {
  if (typeof minion !== "string") return "";
  return minion.startsWith("minion:") ? minion.slice("minion:".length) : minion;
}

export function prefixedMinionId(minion) {
  const bare = bareMinionId(minion);
  return bare ? `minion:${bare}` : "";
}

/** Filter chat messages to those from, to, or referencing tasks of `minionId`. */
export function filterMinionMessages(messages, minionId, tasks = []) {
  const bare = bareMinionId(minionId);
  if (!bare) return [...messages];
  const prefixed = `minion:${bare}`;
  const taskIds = new Set();
  for (const t of tasks) {
    if (!t) continue;
    if (t.minion === bare || t.minion === prefixed || t.assignee === prefixed || t.assignee === bare) {
      if (t.task_id) taskIds.add(t.task_id);
    }
  }
  return messages.filter((m) => {
    if (!m) return false;
    if (m.from === prefixed || m.from === bare || m.to === prefixed || m.to === bare) return true;
    return Boolean(m.refs?.task_id && taskIds.has(m.refs.task_id));
  });
}

/** Extract task->pane_id, minion->pane_id, tasks, and minion list from a kanban board payload. */
export function extractBoardContext(board) {
  const taskPanes = new Map();
  const minionPanes = new Map();
  const tasks = [];
  const minionSet = new Set();
  const cols = board?.columns ?? {};
  for (const list of Object.values(cols)) {
    if (!Array.isArray(list)) continue;
    for (const c of list) {
      if (!c) continue;
      tasks.push(c);
      if (c.task_id && c.pane_id) taskPanes.set(c.task_id, c.pane_id);
      if (c.minion) {
        const bare = bareMinionId(c.minion);
        minionSet.add(bare);
        if (c.pane_id && !minionPanes.has(bare)) minionPanes.set(bare, c.pane_id);
      }
    }
  }
  for (const m of board?.minions ?? []) {
    if (!m?.minion) continue;
    const bare = bareMinionId(m.minion);
    minionSet.add(bare);
    if (m.current_task && taskPanes.has(m.current_task)) {
      minionPanes.set(bare, taskPanes.get(m.current_task));
    }
  }
  return { taskPanes, minionPanes, tasks, minions: [...minionSet].sort() };
}

/** Effective actions for a chat message (judgement offers Confirm and Override while open). */
export function messageActions(msg, missionState = "") {
  if (Array.isArray(msg?.actions) && msg.actions.length > 0) return msg.actions;
  if (msg?.type === "judgement" && missionState !== "done" && missionState !== "failed") {
    return [
      { action: "confirm", label: "Confirm" },
      { action: "override", label: "Override" },
    ];
  }
  return [];
}

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

function defaultNavigate(href) {
  if (typeof window !== "undefined") window.location.assign(href);
}

function formatTime(at) {
  if (!at) return "";
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return String(at);
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

function renderSenderOrRecipient(doc, who, cls, boardCtx, openPane) {
  const bare = bareMinionId(who);
  const isMinion = typeof who === "string" && (who.startsWith("minion:") || boardCtx.minionPanes.has(who));
  const paneId = isMinion ? boardCtx.minionPanes.get(bare) : null;
  if (paneId) {
    const b = node(doc, "button", `chat-link chat-minion-link ${cls}`, who);
    b.type = "button";
    b.title = "Open this minion's app on the canvas";
    b.addEventListener("click", () => openPane(paneId, bare));
    return b;
  }
  return node(doc, "span", cls, who);
}

/** Render chat messages into feedEl via textContent only. */
export function renderChatMessages(feedEl, messages, opts = {}) {
  const doc = opts.doc ?? feedEl.ownerDocument;
  const boardCtx = opts.boardCtx ?? { taskPanes: new Map(), minionPanes: new Map() };
  const navigate = opts.navigate ?? defaultNavigate;
  const openPane =
    opts.openPane ??
    ((paneId) => {
      navigate(canvasHref(paneId));
    });
  const missionState = opts.missionState ?? "";

  if (!Array.isArray(messages) || messages.length === 0) {
    feedEl.replaceChildren(node(doc, "p", "chat-empty", opts.emptyText ?? "No chat messages yet."));
    return;
  }

  // R78: the open judgement waits at the top while the mission waits for the owner (it used to sit as message ~45 of 51).
  const buttons = opts.judgementButtons !== false;
  let pinnedMsg = null;
  if (missionState === "judging") {
    for (const m of messages) if (m?.type === "judgement" && !(Array.isArray(m.actions) && m.actions.some((x) => x.done))) pinnedMsg = m;
  }
  const ordered = pinnedMsg ? [pinnedMsg, ...messages.filter((m) => m !== pinnedMsg)] : messages;

  const items = [];
  for (const msg of ordered) {
    const type = MSG_TYPES.includes(msg.type) ? msg.type : "text";
    const card = node(doc, "article", `card chat-msg chat-type-${type}`);
    if (msg.msg_id) {
      card.id = `msg-${msg.msg_id}`;
      card.dataset.msgId = msg.msg_id;
    }
    card.dataset.type = type;
    if (msg.severity) card.dataset.severity = msg.severity;

    const head = node(doc, "header", "chat-msg-head");
    head.append(renderSenderOrRecipient(doc, msg.from || "overlord", "chat-sender", boardCtx, openPane));
    if (msg.to) {
      head.append(node(doc, "span", "chat-arrow", "→"));
      head.append(renderSenderOrRecipient(doc, msg.to, "chat-recipient", boardCtx, openPane));
    }
    head.append(node(doc, "span", `chat-type-badge chat-badge-${type}`, type));
    if (msg.severity) head.append(node(doc, "span", `chat-severity chat-severity-${msg.severity}`, msg.severity));
    const when = formatTime(msg.at);
    if (when) head.append(node(doc, "span", "chat-time", when));
    card.append(head);

    const refs = msg.refs ?? {};
    const evidence = Array.isArray(msg.evidence_refs)
      ? msg.evidence_refs
      : Array.isArray(refs.evidence_refs)
        ? refs.evidence_refs
        : [];
    if (refs.task_id || refs.finding_id || refs.request_id || evidence.length > 0) {
      const refRow = node(doc, "div", "chat-msg-refs");
      if (refs.task_id) {
        const paneId = boardCtx.taskPanes.get(refs.task_id);
        if (paneId) {
          const btn = node(doc, "button", "chat-link chat-task-link", `task ${refs.task_id}`);
          btn.type = "button";
          btn.title = "Open task app on the canvas";
          btn.addEventListener("click", () => openPane(paneId));
          refRow.append(btn);
        } else {
          refRow.append(node(doc, "span", "chat-ref", `task ${refs.task_id}`));
        }
      }
      if (refs.finding_id) refRow.append(node(doc, "span", "chat-ref", `finding ${refs.finding_id}`));
      if (refs.request_id) refRow.append(node(doc, "span", "chat-ref", `request ${refs.request_id}`));
      for (const evRef of evidence) {
        const a = node(doc, "a", "chat-evidence-link", evRef.slice(0, 18));
        a.href = opts.blobHref ? opts.blobHref(evRef) : `/mission/api/blobs/${encodeURIComponent(evRef)}`;
        a.title = evRef;
        refRow.append(a);
      }
      card.append(refRow);
    }

    if (msg === pinnedMsg) {
      card.className += " chat-pinned";
      if (card.style) {
        card.style.position = "sticky";
        card.style.top = "0";
      }
      card.append(node(doc, "p", "chat-pin-note", buttons ? "Waiting for you: confirm or override the goals." : "Waiting for you: check the goals and press Complete."));
    }
    card.append(node(doc, "p", "chat-msg-body", msg.text ?? ""));

    if (typeof msg.msg_id === "string" && msg.msg_id.startsWith("report:") && typeof msg.text === "string") {
      const picLines = msg.text.split("\n").map((l) => /^- (.+?): (\S+)$/.exec(l.trim())).filter(Boolean);
      if (picLines.length > 0) {
        const pics = node(doc, "div", "chat-report-pictures");
        for (const m of picLines) {
          const fig = node(doc, "figure", "chat-report-figure");
          const img = node(doc, "img", "chat-report-img");
          img.src = opts.blobHref ? opts.blobHref(m[2]) : `/mission/api/blobs/${encodeURIComponent(m[2])}`;
          img.alt = m[1];
          fig.append(img, node(doc, "figcaption", "chat-report-caption", m[1]));
          pics.append(fig);
        }
        card.append(pics);
      }
    }

    const actions = msg.type === "judgement" && !buttons ? [] : messageActions(msg, missionState);
    if (actions.length > 0) {
      const bar = node(doc, "div", "chat-msg-actions");
      const hasOpenNoteAction = actions.some((a) => !a.done && (a.action === "redirect" || a.action === "ask" || a.action === "override"));
      let noteInput = null;
      if (hasOpenNoteAction) {
        noteInput = node(doc, "input", "chat-action-note");
        noteInput.type = "text";
        noteInput.placeholder = "Note (required for redirect)";
        noteInput.setAttribute("aria-label", "Action note");
        bar.append(noteInput);
      }
      for (const a of actions) {
        if (a.done) {
          bar.append(node(doc, "span", "chat-action-done", a.done));
        } else {
          const btn = node(doc, "button", `btn btn-small chat-action-btn chat-action-${a.action}`, a.label || a.action);
          btn.type = "button";
          btn.dataset.action = a.action;
          btn.addEventListener("click", () => {
            opts.onAction?.(msg, a, noteInput?.value?.trim?.() ?? "", noteInput);
          });
          bar.append(btn);
        }
      }
      card.append(bar);
    }

    items.push(card);
  }
  feedEl.replaceChildren(...items);
}

/**
 * Mount the live mission chat into `el`.
 * ctx = { missionId?, minionId?, apiBase?, fetch?, EventSource?, navigate?, onFocusPane?, board?, missionState?, confirmRoute?, overrideRoute? }
 */
export function mountChat(el, ctx = {}) {
  const doc = el.ownerDocument;
  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(ctx.EventSource);
  const navigate = ctx.navigate ?? defaultNavigate;

  let missionId = ctx.missionId ?? "";
  const minionId = bareMinionId(ctx.minionId ?? "");
  let missionState = ctx.missionState ?? "";
  let messages = [];
  let boardCtx = extractBoardContext(ctx.board);
  let closed = false;

  const header = node(doc, "div", "panel-header chat-header");
  const title = node(doc, "h2", "chat-title", minionId ? `Chat · ${minionId}` : "Mission Chat");
  const countPill = node(doc, "span", "count-pill chat-count", "0 messages");
  header.append(title, countPill);

  const feed = node(doc, "div", "chat-feed");
  feed.setAttribute("aria-live", "polite");

  const feedback = node(doc, "p", "feedback-line chat-feedback");
  feedback.setAttribute("aria-live", "polite");

  const form = node(doc, "form", "chat-form");
  const row = node(doc, "div", "chat-input-row");

  const toSelect = node(doc, "select", "chat-to-picker");
  toSelect.setAttribute("aria-label", "Send to");

  const input = node(doc, "input", "chat-input");
  input.type = "text";
  input.placeholder = minionId ? `Message or steer ${minionId}...` : "Message overlord or steer a minion...";
  input.setAttribute("aria-label", "Chat message");

  const sendBtn = node(doc, "button", "btn btn-primary chat-send", "Send");
  sendBtn.type = "submit";

  row.append(toSelect, input, sendBtn);
  form.append(row);

  el.replaceChildren(header, feed, feedback, form);
  el.dataset.chatMounted = "1";

  function syncToPicker() {
    const prev = toSelect.value;
    const opts = [];
    const overlordOpt = node(doc, "option", "", "To: Overlord");
    overlordOpt.value = "";
    opts.push(overlordOpt);

    const known = new Set(boardCtx.minions);
    if (minionId) known.add(minionId);
    for (const m of [...known].sort()) {
      const opt = node(doc, "option", "", `To: minion:${m}`);
      opt.value = `minion:${m}`;
      opts.push(opt);
    }
    toSelect.replaceChildren(...opts);
    if (prev && [...known].some((m) => `minion:${m}` === prev)) {
      toSelect.value = prev;
    } else if (minionId && !prev) {
      toSelect.value = `minion:${minionId}`;
    } else {
      toSelect.value = "";
    }
  }

  function setStatus(text, tone = "") {
    feedback.textContent = text;
    feedback.className = tone ? `feedback-line chat-feedback ${tone}` : "feedback-line chat-feedback";
  }

  function openPane(paneId, minion) {
    if (typeof ctx.onFocusPane === "function") {
      ctx.onFocusPane({ pane_id: paneId, minion });
      return;
    }
    navigate(canvasHref(paneId));
  }

  async function handleAction(msg, actionObj, note, noteInput) {
    if (!missionId || !doFetch) return;
    if (actionObj.action === "redirect" && !note) {
      setStatus("Enter a note to redirect.", "error");
      noteInput?.focus?.();
      return;
    }
    const route = actionRoute(missionId, msg.msg_id, actionObj.action, {
      apiBase: base,
      confirmRoute: ctx.confirmRoute,
      overrideRoute: ctx.overrideRoute,
    });
    try {
      const res = await doFetch(route, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(note ? { note } : {}),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => null);
        throw new Error(err?.error?.message ?? `HTTP ${res.status}`);
      }
      setStatus(`${actionObj.label || actionObj.action} sent.`, "ok");
      await refresh();
    } catch (err) {
      setStatus(err?.message ?? String(err), "error");
    }
  }

  function draw() {
    const visible = minionId ? filterMinionMessages(messages, minionId, boardCtx.tasks) : messages;
    countPill.textContent = `${visible.length} ${visible.length === 1 ? "message" : "messages"}`;
    renderChatMessages(feed, visible, {
      doc,
      boardCtx,
      navigate,
      openPane,
      missionState,
      judgementButtons: ctx.judgementButtons,
      onAction: handleAction,
      blobHref: ctx.blobHref,
      emptyText: missionId ? "No chat messages yet." : "Select a mission to view chat.",
    });
    const enabled = Boolean(missionId);
    input.disabled = !enabled;
    sendBtn.disabled = !enabled;
    toSelect.disabled = !enabled;
  }

  async function refreshBoard() {
    if (!doFetch || (!missionId && !minionId)) return;
    const url = missionId
      ? `${base}/${encodeURIComponent(missionId)}/kanban`
      : `${base}/kanban?minion=${encodeURIComponent(minionId)}`;
    try {
      const res = await doFetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      boardCtx = extractBoardContext(await res.json());
      syncToPicker();
    } catch {
      // Board metadata is optional for rendering chat text.
    }
  }

  async function refresh() {
    syncToPicker();
    if (!missionId) {
      messages = [];
      draw();
      return;
    }
    if (!doFetch) return;
    try {
      const q = minionId ? `?minion=${encodeURIComponent(minionId)}` : "";
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/chat${q}`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const list = await res.json();
      messages = Array.isArray(list) ? list : [];
      if (boardCtx.tasks.length === 0) await refreshBoard();
      draw();
    } catch (err) {
      setStatus(`Chat unavailable: ${err?.message ?? err}`, "error");
    }
  }

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    const text = input.value?.trim?.() ?? "";
    if (!text || !missionId || !doFetch) return;
    const to = toSelect.value || undefined;
    void (async () => {
      try {
        const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(to ? { text, to } : { text }),
        });
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error?.message ?? `HTTP ${res.status}`);
        }
        input.value = "";
        setStatus("", "");
        await refresh();
      } catch (err) {
        setStatus(err?.message ?? String(err), "error");
      }
    })();
  });

  let es = null;
  if (ES) {
    es = new ES(`${base}/stream`);
    es.addEventListener("chat", (ev) => {
      if (closed) return;
      const data = parseStreamEvent(ev);
      if (shouldRefreshForStreamEvent("chat", data, missionId)) void refresh();
    });
    es.addEventListener("kanban", (ev) => {
      if (closed) return;
      const data = parseStreamEvent(ev);
      if (shouldRefreshForStreamEvent("kanban", data, missionId)) {
        boardCtx = extractBoardContext(data);
        syncToPicker();
        draw();
      }
    });
  }

  syncToPicker();
  const ready = refresh();

  return {
    ready,
    refresh,
    setMission(nextId, nextState = "") {
      missionId = nextId || "";
      if (nextState) missionState = nextState;
      return refresh();
    },
    setBoard(board) {
      boardCtx = extractBoardContext(board);
      syncToPicker();
      draw();
    },
    messages: () => [...messages],
    close() {
      closed = true;
      es?.close?.();
    },
  };
}

function missionFromLocation(loc) {
  const q = new URLSearchParams(loc?.search || "").get("mission");
  if (q) return q;
  const m = /^\/mission\/([^/]+)\/?$/.exec(loc?.pathname || "");
  return m && m[1] !== "static" && m[1] !== "api" && !m[1].includes(".") ? decodeURIComponent(m[1]) : "";
}

// On the /mission/ page: mount into #chat unless already mounted.
if (typeof document !== "undefined" && typeof window !== "undefined") {
  const el = document.getElementById("chat");
  if (el && !el.dataset.chatMounted) {
    const initial = missionFromLocation(window.location);
    const chat = mountChat(el, { missionId: initial });
    const picker = document.getElementById("mission-picker");
    if (picker) {
      picker.addEventListener("change", () => {
        void chat.setMission(picker.value);
      });
    }
    if (!initial && typeof fetch === "function") {
      void fetch(`${API_BASE}/missions`, { headers: { Accept: "application/json" } })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          const firstId = d?.missions?.[0]?.mission_id;
          if (firstId && (!picker || !picker.value || picker.value === firstId)) {
            void chat.setMission(firstId, d?.missions?.[0]?.state ?? "");
          }
        })
        .catch(() => {});
    }
  }
}
