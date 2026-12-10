// Shared Agent Chat assistant panel for mission-setup, team, and operate pages (T205).
// Specification references:
// - specs/015-ui-flow/spec.md design decision 4 (overlord-assist no-tools session), scenario 2
// - specs/015-ui-flow/tasks.md 'HTTP shapes' (GET/POST /mission/api/assist) and 'Assist patches'
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

import { createVoice, splitSentences } from "./voice.mjs";

const API_BASE = "/mission/api";

function ensureVoiceCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[data-trellis-voice-css="1"]')) return;
  const href = import.meta?.url ? new URL("./voice.css", import.meta.url).href : "/mission/static/voice.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trellis-voice-css", "1");
  doc.head.append(link);
}

function detectReplyLang(text) {
  return /[\u4e00-\u9fff]/.test(String(text || "")) ? "zh" : "en";
}

function pickBrowserVoice(voices, lang) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const prefix = lang === "zh" ? "zh" : "en";
  const matching = voices.filter((v) => String(v?.lang || "").toLowerCase().startsWith(prefix));
  if (matching.length === 0) return null;
  if (lang === "zh") {
    return matching.find((v) => String(v.lang).toLowerCase() === "zh-cn") || matching[0];
  }
  return matching.find((v) => v.default) || matching.find((v) => String(v.lang).toLowerCase() === "en-us") || matching[0];
}

const SAMPLE_MESSAGES = {
  mission: [
    {
      msg_id: "sample-m1",
      role: "agent",
      text: "Ask me to draft your objective, sub objectives, roles, or systems.",
      at: "",
    },
  ],
  team: [
    {
      msg_id: "sample-t1",
      role: "agent",
      text: "Ask how many agents to add or how to name your team members.",
      at: "",
    },
  ],
  operate: [
    {
      msg_id: "sample-o1",
      role: "agent",
      text: "Ask about mission progress, current stage, or next steps.",
      at: "",
    },
  ],
};

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

const MINION_TTL_MS = 10000;

// R57: a node key (n_zdccf6cctgfx3lto5fz4dih5q) is never shown as a name; it only goes into title= tooltips.
const RAW_ID_RE = /\bn_[a-z0-9]{8,}\b/gi;
const UNNAMED = "Machine (unnamed)";
function friendly(name) {
  const n = String(name ?? "").replace(/ agent$/, "").trim();
  if (!n || /^n_[a-z0-9]{8,}$/i.test(n)) return UNNAMED;
  return n.replace(RAW_ID_RE, UNNAMED);
}
// v1.1.1 D18 (R193): the Talk to entry of the chat with no mission
const OVERLORD = "Overlord";
/** R193: a name from the node, shown as is; a node key inside it is never shown. */
function plainName(v, fallback) {
  return String(v ?? "").trim().replace(RAW_ID_RE, UNNAMED) || fallback;
}
function handleOf(label) {
  return String(label).toLowerCase().replace(/\s+/g, "-");
}
function clock(at) {
  const d = new Date(at);
  if (!at || Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** R80: who answered, in plain words (the owner themselves, or the login the server recorded). */
function whoWords(by) {
  const v = String(by ?? "").trim();
  return !v || v === "owner" || v === "me" ? "you" : v.replace(/^human:/, "");
}

/** R113k: an approval waits at most 15 minutes. Open = still waiting and its end time (expires_at) has not passed on this page's clock. */
// R123 (Kheira v1.0.7): chat commands. Typed at the very start of a message; an unknown /word is sent as normal text.
export const CHAT_COMMANDS = [
  { name: "new", usage: "/new", line: "Start a fresh chat (same as New chat)." },
  { name: "stop", usage: "/stop", line: "End the running turn and close its open approvals." },
  { name: "steer", usage: "/steer <text>", line: "Add guidance to the running turn without stopping it." },
  { name: "btw", usage: "/btw <question>", line: "Ask a short side question; the running task is not touched." },
  { name: "verbose", usage: "/verbose on|off", line: "Show or hide the agent's step-by-step lines while it works." },
];

/** {name, arg} for "/stop", "/steer use the blue one"; null for plain text and for an unknown /word. */
export function parseChatCommand(text) {
  if (typeof text !== "string") return null;
  const m = /^\/([a-z]+)(?:\s+([\s\S]*))?$/i.exec(text.trim());
  if (!m) return null;
  const name = m[1].toLowerCase();
  if (!CHAT_COMMANDS.some((c) => c.name === name)) return null;
  return { name, arg: (m[2] ?? "").trim() };
}

export function approvalIsOpen(a, nowMs) {
  if (!a || a.state !== "pending") return false;
  if (a.expires_at) {
    const ms = Date.parse(a.expires_at);
    if (Number.isFinite(ms) && nowMs >= ms) return false;
  }
  return true;
}

/** R113k: "14 minutes", "1 minute", "less than a minute": what is left, in plain words. */
function leftWords(ms) {
  if (ms < 60_000) return "less than a minute";
  const min = Math.ceil(ms / 60_000);
  return `${min} minute${min === 1 ? "" : "s"}`;
}

/** R113k: how long an approval may be open before the panel slows its poll (1 minute), and the slowest it then polls (every 5 s). */
const APPROVAL_SLOW_AFTER_MS = 60_000;
const APPROVAL_SLOW_POLL_MS = 5000;

/** R80 / R113k: the line under an approval message: the choice with who and when, the countdown while it waits, or that it ran out of time or was stopped. */
export function approvalNote(a, nowMs) {
  if (a.state === "approved" || a.state === "denied" || a.state === "changed" || (a.state === "cancelled" && a.decided_at)) {
    const t = clock(a.decided_at);
    const verb = a.state === "approved" ? "Approved" : a.state === "changed" ? "Change requested" : a.state === "cancelled" ? "Cancelled" : "Denied";
    return t ? `${verb} by ${whoWords(a.decided_by)} at ${t}` : "";
  }
  if (a.state === "expired" || a.state === "timeout") return "Ran out of time. Nothing was done.";
  if (a.state === "cancelled" && a.stopped) return "Stopped. Nothing was done.";
  if (a.state === "pending" && a.expires_at) {
    const ms = Date.parse(a.expires_at);
    if (Number.isFinite(ms)) return nowMs >= ms ? "This request ran out of time. Nothing was done." : `Runs out of time in ${leftWords(ms - nowMs)}.`;
  }
  return "";
}

function buildAssistUrl(base, screen, missionId, sessionId) {
  const qs = new URLSearchParams();
  qs.set("screen", screen || "mission");
  if (missionId) qs.set("mission_id", missionId);
  // R163: after New chat every history read names the new session, so an old session's messages never come back
  if (sessionId) qs.set("session_id", sessionId);
  return `${base}/assist?${qs.toString()}`;
}

/**
 * Mount the Agent Chat assistant panel into `el`.
 * opts = { screen, missionId?, getForm?, applyPatch?, fetch?, doc?, apiBase?, pollMs? }
 * pollMs (default 1500, 0 = off): while the agent works, or an approval waits for the owner, the panel asks for
 * approval messages (msg.approval) so Approve / Deny show up in the chat before the answer arrives.
 * idlePollMs (default 0 = off; the Operation page sets it): keep asking while the owner has typed nothing, so a mission
 * step that waits for the owner shows up in the chat by itself. On the operate screen with a mission, the confirmations
 * of that mission's order card (the minions' pane actions the overlord's own pane controller never announces) are chat
 * approvals too.
 */
export function mountAssist(el, opts = {}) {
  const doc = opts.doc ?? el.ownerDocument;
  ensureVoiceCss(doc);
  const win = opts.win ?? doc?.defaultView ?? globalThis.window ?? globalThis;
  const synth = opts.speechSynthesis ?? win?.speechSynthesis ?? null;
  const UtteranceCtor = opts.SpeechSynthesisUtterance ?? win?.SpeechSynthesisUtterance ?? globalThis.SpeechSynthesisUtterance ?? null;
  const base = opts.apiBase ?? API_BASE;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  let screen = opts.screen ?? "mission";
  let missionId = opts.missionId ?? "";
  let customSessionId = null;
  function currentSessionId() {
    return customSessionId || `assist-${screen || "mission"}${missionId ? `-${missionId}` : ""}`;
  }
  let sending = false;
  let waiting = false;
  // R181 review fix (t_92c8d907 #1): the owner may send while an answer runs; the server queues the message (turn_queue.ts) and
  // answers it after the ones before it. These are the questions sent here whose POST is still open, oldest first, with the agent
  // they went to (`key`: the server keeps one queue per agent, so only a question to the same agent waits).
  let assistInflight = 0;
  const inflightOwners = [];
  let hasLoadedOnce = false;
  let userScrolledUp = false;
  let lastMsgSignature = "";
  let messages = [];
  const appliedIds = new Set();
  const appliedMsgs = new WeakSet();
  const pollMs = typeof opts.pollMs === "number" ? opts.pollMs : 1500;
  const idlePollMs = typeof opts.idlePollMs === "number" && opts.idlePollMs > 0 ? opts.idlePollMs : 0;
  // R165: while the mission's own lines keep arriving (the server says `live`) the panel asks every few seconds, not every idlePollMs
  const livePollMs = typeof opts.livePollMs === "number" && opts.livePollMs > 0 ? opts.livePollMs : 3000;
  const LIVE_HOLD_MS = 150_000;
  let missionLive = false;
  let liveUntil = 0;
  // R165: New chat hides the mission lines shown so far (when this window's own New chat id was never saved on the node, its history cannot say where the chat began)
  let missionLineCut = "";
  const missionLineHidden = (m) => m?.mission_line === true && missionLineCut !== "" && String(m.at ?? "") <= missionLineCut;
  const nowMs = opts.now ?? (() => Date.now());
  const agentsPollMs = typeof opts.agentsPollMs === "number" ? opts.agentsPollMs : (opts.feed ? 30_000 : 0);
  let lastAgentsAt = -Infinity;
  let unsubPoll = null;
  let pollTimer = null;
  let pollInFlight = false;
  let lastNoteSig = "";
  let closed = false;
  // D24: another screen's agent turn is running (the server says so with the history)
  let remoteWorking = false;
  // D101: the node's chat session as the last poll or New chat told us. When it changes under us (New chat pressed in another
  // window or in the browser add-on) this window starts empty too; a node that names none (the overlord) never clears anything.
  let seenChatSession = null;
  const deciding = new Set();
  // R124 (Kheira v1.0.7): verbose. One short line per step the agent takes, under "Thinking…", then folded into one "N steps" line.
  // On by default; the choice is remembered per chat (this screen and mission) in the browser.
  let liveSteps = [];
  const openFolds = new Set();
  const memStore = new Map();
  function verboseKey() {
    return `trellis.assist.verbose:${screen || "mission"}:${missionId || ""}`;
  }
  function storeGet(k) {
    try {
      const st = opts.storage ?? win?.localStorage;
      if (st && typeof st.getItem === "function") return st.getItem(k);
    } catch {}
    return memStore.get(k) ?? null;
  }
  function storeSet(k, v) {
    memStore.set(k, v);
    try {
      const st = opts.storage ?? win?.localStorage;
      if (st && typeof st.setItem === "function") st.setItem(k, v);
    } catch {}
  }
  function isVerbose() {
    return storeGet(verboseKey()) !== "off";
  }
  function setVerbose(on) {
    storeSet(verboseKey(), on ? "on" : "off");
    syncVerboseBtn();
    draw();
  }

  function isApplied(msg) {
    return appliedMsgs.has(msg) || (Boolean(msg?.msg_id) && appliedIds.has(msg.msg_id));
  }

  function markApplied(msg) {
    appliedMsgs.add(msg);
    if (msg?.msg_id) appliedIds.add(msg.msg_id);
  }

  el.classList.add("assist-panel", "card");

  const header = node(doc, "div", "assist-header");
  const titleWrap = node(doc, "h3", "assist-title");
  titleWrap.append(node(doc, "span", "assist-title-text", "Agent Chat "));
  const dot = node(doc, "span", "assist-dot assist-dot-ok", "●");
  dot.dataset.status = "ok";
  dot.setAttribute("aria-label", "Ready");
  titleWrap.append(dot);

  const sampleTag = node(doc, "span", "sample-tag", "Sample data");
  sampleTag.hidden = true;
  const newChatBtn = node(doc, "button", "btn assist-new-chat", "New chat");
  newChatBtn.setAttribute("title", "Start a new chat");
  newChatBtn.type = "button";
  newChatBtn.setAttribute("aria-label", "New chat");
  const verboseBtn = node(doc, "button", "btn assist-verbose-toggle", "Steps");
  verboseBtn.type = "button";
  verboseBtn.setAttribute("title", "Show or hide what the agent is doing, step by step");
  function syncVerboseBtn() {
    const on = isVerbose();
    verboseBtn.setAttribute("aria-pressed", on ? "true" : "false");
    verboseBtn.setAttribute("aria-label", on ? "Steps are shown. Press to hide them" : "Steps are hidden. Press to show them");
    verboseBtn.textContent = on ? "Steps: on" : "Steps: off";
  }
  verboseBtn.addEventListener("click", (ev) => {
    ev.preventDefault?.();
    setVerbose(!isVerbose());
  });
  header.append(titleWrap, sampleTag, verboseBtn, newChatBtn);
  syncVerboseBtn();

  // R45: "Talk to" picker: the chat helper (default) or a task agent of the selected mission.
  const talkRow = node(doc, "div", "assist-talk at-talk");
  talkRow.setAttribute("aria-label", "Talk to");
  talkRow.hidden = true;
  // D21: one plain line under the picker while the mission has no task agents, so the helper being alone is explained
  const TALK_EMPTY_HINT = "No task agents yet - they appear when the mission's tasks start";
  const talkHint = node(doc, "p", "assist-talk-hint");
  talkHint.hidden = true;
  let agentList = [];
  // R49 + R55: the Mission agent and every online machine's own agent (GET assist/talk). Picked, they answer through the
  // assist POST with `to`, so their replies come back in the same shared history as the helper's.
  let assistTargets = [];
  let overlordInfo = null;
  let bannerShown = false;
  let offlineTargets = []; // R57: machines that are down: listed dimmed, never selectable
  // v1.1.1 D18 (R193): GET assist/talk's `talk` list (Overlord, open missions, other machines), or null from a node that sends none (a minion
  // until card D20): then the older picker (helper, Mission agent, machines, task agents) is drawn as before.
  let talkList = null;
  // R193: the plain name of the mission whose chat this is (the page's mission, or the one picked in Talk to); never its id
  let missionLabel = String(opts.mission?.name ?? "").trim();
  let talkTo = null; // null = chat helper, else an agent of GET chat/agents (a real task of the mission)
  let offerResume = null; // { text, agent } after a not-running refusal
  const resumeRow = node(doc, "div", "assist-resume");
  resumeRow.hidden = true;

  // R78: an open judgement waits at the top of the chat (outside the scrolling log) while the mission waits for the owner.
  // The one Complete button is beside the mission picker (goal-check.mjs); this only points there.
  const pinBox = node(doc, "div", "assist-pin");
  pinBox.setAttribute("role", "status");
  pinBox.hidden = true;
  const log = node(doc, "div", "assist-log");
  log.setAttribute("aria-live", "polite");

  const newMsgChip = node(doc, "button", "assist-new-messages", "New messages ↓");
  newMsgChip.setAttribute("title", "Jump to the newest message");
  newMsgChip.type = "button";
  newMsgChip.hidden = true;

  const suggestionsRow = node(doc, "div", "assist-suggestions");
  suggestionsRow.hidden = true;

  const errorLine = node(doc, "p", "assist-error");
  errorLine.setAttribute("aria-live", "polite");

  const form = node(doc, "form", "assist-form");
  const input = node(doc, "textarea", "assist-input");
  input.rows = 1;
  input.setAttribute("rows", "1");
  input.placeholder = "Ask how to fill this in…";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("aria-label", "Ask agent");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-expanded", "false");
  input.value = "";

  const sendBtn = node(doc, "button", "btn assist-send", "Send");
  sendBtn.setAttribute("title", "Send message (Enter)");
  sendBtn.type = "submit";
  sendBtn.disabled = true; // R58: nothing to send yet
  const talkBtn = node(doc, "button", "btn voice-btn assist-voice-talk", "Talk");
  talkBtn.type = "button";
  talkBtn.setAttribute("aria-pressed", "false");
  talkBtn.hidden = true;
  const muteBtn = node(doc, "button", "btn voice-btn assist-voice-mute", "Mute mic");
  muteBtn.type = "button";
  muteBtn.setAttribute("aria-pressed", "false");
  muteBtn.hidden = true;
  const voiceStatus = node(doc, "span", "voice-status assist-voice-status");
  voiceStatus.setAttribute("aria-live", "polite");
  voiceStatus.hidden = true;
  const voiceRow = node(doc, "div", "assist-voice-row voice-bar");
  voiceRow.hidden = true;
  voiceRow.append(muteBtn, voiceStatus);

  const mentionHint = node(doc, "p", "assist-mention-hint");
  mentionHint.hidden = true;
  const mentionList = node(doc, "ul", "assist-mention-list");
  mentionList.setAttribute("role", "listbox");
  mentionList.setAttribute("aria-label", "Agents");
  mentionList.hidden = true;
  // R123: typing "/" lists the four commands with one plain line each
  const slashList = node(doc, "ul", "assist-mention-list assist-slash-list");
  slashList.setAttribute("role", "listbox");
  slashList.setAttribute("aria-label", "Chat commands");
  slashList.hidden = true;
  form.append(mentionList, slashList, input, sendBtn, talkBtn);

  el.replaceChildren(header, talkRow, talkHint, pinBox, log, newMsgChip, suggestionsRow, errorLine, resumeRow, voiceRow, form, mentionHint);
  el.dataset.assistMounted = "1";

  // R58: Send is off while the input is empty or a send is in flight
  function updateSend() {
    // R123: a command is never held back by the running turn
    // R181: nor is a question while only answers run here (the server queues it), so the owner can ask a few in a row
    sendBtn.disabled = (sending && assistInflight === 0 && !parseChatCommand(input.value ?? "")) || (input.value ?? "").trim() === "";
  }

  function resizeInput() {
    updateSend();
    if (!input.style) return;
    input.style.height = "auto";
    if (typeof input.scrollHeight === "number" && input.scrollHeight > 0) {
      input.style.height = `${input.scrollHeight}px`;
    }
  }

  function renderSuggestions(list) {
    const items = Array.isArray(list) ? list : [];
    if (items.length === 0) {
      suggestionsRow.replaceChildren();
      suggestionsRow.hidden = true;
      return;
    }
    const chips = items.map((entry) => {
      const label = typeof entry === "string" ? entry : entry?.label ?? entry?.text ?? "";
      const text = typeof entry === "string" ? entry : entry?.text ?? entry?.label ?? "";
      const chip = node(doc, "button", "assist-suggestion-chip", label);
      chip.type = "button";
      chip.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        input.value = text;
        resizeInput();
        input.focus?.();
      });
      return chip;
    });
    suggestionsRow.replaceChildren(...chips);
    suggestionsRow.hidden = false;
  }

  if (Array.isArray(opts.suggestions) && opts.suggestions.length > 0) {
    renderSuggestions(opts.suggestions);
  }

  function isNearBottom() {
    const sh = log.scrollHeight;
    const ch = log.clientHeight;
    if (typeof sh !== "number" || typeof ch !== "number") return true;
    if (sh <= ch) return true;
    const st = typeof log.scrollTop === "number" ? log.scrollTop : 0;
    return sh - ch - st <= 24;
  }

  function scrollToBottom() {
    const sh = log.scrollHeight;
    log.scrollTop = typeof sh === "number" && sh > 0 ? sh : 1e9;
    userScrolledUp = false;
    newMsgChip.hidden = true;
  }

  log.addEventListener("scroll", () => {
    if (isNearBottom()) {
      userScrolledUp = false;
      newMsgChip.hidden = true;
    } else {
      userScrolledUp = true;
    }
  });

  newMsgChip.addEventListener("click", (ev) => {
    ev.preventDefault?.();
    scrollToBottom();
  });

  function setStatus(status) {
    dot.dataset.status = status;
    dot.className = `assist-dot assist-dot-${status}`;
    dot.setAttribute("aria-label", status === "wait" ? "Thinking" : status === "error" ? "Error" : "Ready");
  }

  // R57: the friendly name of a machine node, from the picker's lists
  function labelOfNode(id) {
    const t = [...assistTargets, ...offlineTargets].find((x) => x.node === id);
    return t ? targetLabel(t) : UNNAMED;
  }

  function friendlyText(text) {
    return String(text).replace(RAW_ID_RE, (id) => labelOfNode(id));
  }

  function isFastReply(msg) {
    return msg?.role === "agent" && typeof msg.text === "string" && msg.text.includes("⚡ fast path");
  }

  function targetForReply(msg) {
    const list = [...assistTargets, ...offlineTargets];
    if (msg?.to) {
      return list.find((t) => t.to === msg.to) ?? { to: msg.to, assist: true };
    }
    if (msg?.agentName) {
      const want = friendly(msg.agentName);
      const hit = list.find((t) => targetLabel(t) === want || t.name === msg.agentName || t.node === msg.agentName);
      if (hit) return hit;
    }
    const text = String(msg?.text ?? "");
    return (
      list.find(
        (t) =>
          text.startsWith(`${targetLabel(t)}:`) ||
          (t.name && text.startsWith(`${t.name}:`)) ||
          (t.node && (text.startsWith(`${t.node}:`) || text.startsWith(`${t.node} agent:`))),
      ) ?? null
    );
  }

  /** Who answered: dot + friendly name (raw id only in the tooltip) + time. */
  function fromLine(msg) {
    let name = msg.agentName ? friendly(msg.agentName) : "";
    let raw = "";
    if (!name) {
      const hit = targetForReply(msg);
      // R193: a mission's line, or any reply once the node sends the Talk to list, is named by its chat (the mission, or the Overlord)
      name = hit ? targetLabel(hit) : msg?.mission_line || talkList ? chatName() : "Chat agent";
      raw = hit?.node ?? "";
    } else {
      raw = [...assistTargets, ...offlineTargets].find((t) => targetLabel(t) === name)?.node ?? "";
    }
    const row = node(doc, "div", "assist-msg-from at-row");
    if (raw) row.setAttribute("title", raw);
    row.append(node(doc, "span", "sd", "●"), node(doc, "span", "nm", name));
    const time = clock(msg.at);
    if (time) row.append(node(doc, "span", "t", time));
    return row;
  }

  /** R124: the step lines as a list, one plain line each. Text only (textContent), never markup. */
  function stepsList(steps, cls) {
    const ul = node(doc, "ul", cls);
    ul.setAttribute("aria-label", "What the agent is doing");
    for (const st of steps) {
      const li = node(doc, "li", `assist-step assist-step-${st?.kind ?? "action"}${st?.ok === false ? " assist-step-failed" : ""}`, String(st?.text ?? ""));
      ul.append(li);
    }
    return ul;
  }

  /** R124: "N steps" button that opens the folded lines of a finished answer; stays open across redraws. */
  function stepsFold(msg) {
    const wrap = node(doc, "div", "assist-steps-fold");
    const n = msg.steps.length;
    const open = openFolds.has(msg.msg_id);
    const btn = node(doc, "button", "assist-steps-toggle", `${open ? "▾" : "▸"} ${n} ${n === 1 ? "step" : "steps"}`);
    btn.type = "button";
    btn.setAttribute("aria-expanded", open ? "true" : "false");
    btn.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      if (openFolds.has(msg.msg_id)) openFolds.delete(msg.msg_id);
      else openFolds.add(msg.msg_id);
      draw();
    });
    wrap.append(btn);
    if (open) wrap.append(stepsList(msg.steps, "assist-steps"));
    return wrap;
  }

  function renderMessage(msg) {
    const role = msg.role === "owner" ? "owner" : "agent";
    const item = node(doc, "div", `assist-msg assist-msg-${role}`);
    if (msg.unavailable) item.classList.add("assist-msg-unavailable");
    if (msg.side) item.classList.add("assist-msg-side"); // R123: a /btw question or its answer

    if (role === "agent" && !String(msg.msg_id ?? "").startsWith("sample-")) item.append(fromLine(msg));
    if (msg.side) item.append(node(doc, "span", "assist-msg-side-tag", "side note"));
    if (role === "owner" && msg.spoken) {
      item.classList.add("assist-msg-spoken");
      const mic = node(doc, "span", "assist-msg-mic", "🎙");
      mic.setAttribute("title", "Spoken");
      mic.setAttribute("aria-label", "Spoken");
      item.append(mic);
    }
    const textEl = node(doc, "p", "assist-msg-text", role === "agent" ? friendlyText(msg.text ?? "") : (msg.text ?? ""));
    if (msg.unavailable) {
      textEl.append(" ");
      const link = node(doc, "a", "assist-welcome-link", "Set up a model");
      link.href = "welcome.html";
      textEl.append(link);
    }
    // R124: what the agent did for this answer, folded into one "N steps" line the owner can open again
    if (role === "agent" && !msg.approval && Array.isArray(msg.steps) && msg.steps.length > 0 && isVerbose()) item.append(stepsFold(msg));
    item.append(textEl);
    // R181: a question sent while the one before it is still answered waits its turn on the server; one that never got there says so
    if (role === "owner" && (msg.queued || msg.notSent)) {
      item.classList.add(msg.notSent ? "assist-msg-notsent" : "assist-msg-queued");
      item.append(node(doc, "span", "assist-msg-queue-tag", msg.notSent ? `not sent: ${msg.notSent}` : "waiting"));
    }

    if (role === "agent" && msg.approval && typeof msg.approval === "object") {
      item.classList.add("assist-msg-approval");
      item.dataset.approval = String(msg.approval.state ?? "");
      const note = approvalNote(msg.approval, nowMs());
      if (note) item.append(node(doc, "p", "assist-approval-note", note));
      if (approvalIsOpen(msg.approval, nowMs())) {
        const row = node(doc, "div", "assist-approval-actions");
        const busy = deciding.has(msg.approval.request_id);
        if (msg.approval.kind === "plan") {
          const approveBtn = node(doc, "button", "btn assist-approve", "Approve");
          approveBtn.type = "button";
          approveBtn.disabled = busy;
          approveBtn.addEventListener("click", (ev) => {
            ev.preventDefault?.();
            void decideApproval(msg, "approve");
          });
          const changeBtn = node(doc, "button", "btn assist-change", "Change");
          changeBtn.type = "button";
          changeBtn.disabled = busy;
          const cancelBtn = node(doc, "button", "btn assist-cancel", "Cancel");
          cancelBtn.type = "button";
          cancelBtn.disabled = busy;
          cancelBtn.addEventListener("click", (ev) => {
            ev.preventDefault?.();
            void decideApproval(msg, "cancel");
          });
          row.append(approveBtn, changeBtn, cancelBtn);
          item.append(row);

          const changeForm = node(doc, "form", "assist-change-form");
          changeForm.hidden = true;
          const changeInput = doc.createElement("input");
          changeInput.type = "text";
          changeInput.className = "assist-change-input";
          changeInput.placeholder = "What should change?";
          const sendBtn = node(doc, "button", "btn assist-change-send", "Send");
          sendBtn.type = "submit";
          sendBtn.disabled = busy;
          changeForm.append(changeInput, sendBtn);
          changeBtn.addEventListener("click", (ev) => {
            ev.preventDefault?.();
            changeForm.hidden = !changeForm.hidden;
            if (!changeForm.hidden) changeInput.focus?.();
          });
          changeForm.addEventListener("submit", (ev) => {
            ev.preventDefault?.();
            const note = String(changeInput.value || "").trim();
            if (!note) {
              errorLine.textContent = "Please say what should change.";
              return;
            }
            void decideApproval(msg, "change", note);
          });
          item.append(changeForm);
        } else {
          for (const [decision, label, cls] of [["approve", "Approve", "assist-approve"], ["deny", "Deny", "assist-deny"]]) {
            const b = node(doc, "button", `btn ${cls}`, label);
            b.type = "button";
            b.disabled = busy;
            b.addEventListener("click", (ev) => {
              ev.preventDefault?.();
              void decideApproval(msg, decision);
            });
            row.append(b);
          }
          item.append(row);
        }
      }
    }

    if (role === "agent" && msg.patch && typeof msg.patch === "object" && Object.keys(msg.patch).length > 0) {
      const alreadyApplied = isApplied(msg);
      const btn = node(doc, "button", "btn assist-apply", alreadyApplied ? "Applied" : "Apply suggestion");
      btn.type = "button";
      if (alreadyApplied) {
        btn.disabled = true;
        btn.dataset.applied = "1";
      }
      btn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        if (isApplied(msg)) return;
        markApplied(msg);
        btn.textContent = "Applied";
        btn.disabled = true;
        btn.dataset.applied = "1";
        opts.applyPatch?.(msg.patch);
      });
      item.append(btn);
    }

    if (isFastReply(msg)) {
      const bar = node(doc, "div", "assist-fast-bar");
      bar.append(node(doc, "span", "assist-fast-tag", "⚡ fast"));
      const redoBtn = node(doc, "button", "btn assist-redo", "Redo");
      redoBtn.type = "button";
      redoBtn.disabled = sending;
      redoBtn.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        void submitPrompt("redo", { to: targetForReply(msg) });
      });
      bar.append(redoBtn);
      item.append(bar);
    }
    return item;
  }

  function draw(forceScroll = false) {
    const wasAtBottom = !userScrolledUp && isNearBottom();
    const sig = `${messages.length}:${messages[messages.length - 1]?.msg_id ?? ""}:${waiting ? 1 : 0}:${remoteWorking ? 1 : 0}:${liveSteps.length}`;
    const hasNew = sig !== lastMsgSignature;
    lastMsgSignature = sig;

    const nodes = messages.map(renderMessage);
    if (waiting || remoteWorking) {
      nodes.push(node(doc, "div", "assist-thinking", "Thinking…"));
      // R124: one short line per step under the Thinking line (hidden when the owner turned verbose off)
      if (liveSteps.length > 0 && isVerbose()) nodes.push(stepsList(liveSteps, "assist-steps assist-steps-live"));
    }
    bannerShown = selectedOffline();
    if (bannerShown) nodes.push(offlineBanner());
    log.replaceChildren(...nodes);

    if (!hasLoadedOnce || forceScroll) {
      hasLoadedOnce = true;
      scrollToBottom();
    } else if (hasNew) {
      if (wasAtBottom) {
        scrollToBottom();
      } else {
        newMsgChip.hidden = false;
      }
    } else if (wasAtBottom) {
      scrollToBottom();
    }

    updateSend();
  }

  /** Approve / Deny / Change / Cancel of an approval message: the core canvas route first, the node-local /assist/approval as fallback. */
  async function decideApproval(msg, decision, note) {
    const id = msg.approval?.request_id;
    if (!id || !doFetch || deciding.has(id)) return;
    deciding.add(id);
    errorLine.textContent = "";
    draw();
    try {
      // The owner's decision goes first through the core canvas route (it decides as human:<login>, the only
      // principal the core lets decide an approval; the node's own aux socket is refused). Where the page has no
      // such route (a bare minion page: 404, or 405 for a POST to an unknown path) the node-local route is the fallback.
      const state = decision === "approve" ? "approved" : decision === "change" ? "changed" : decision === "cancel" ? "cancelled" : "denied";
      const body = { decision };
      if (msg.approval.node) body.node = msg.approval.node;
      // R80 / R112c: run:<n> and plan:<id> are this node's own approvals, not core ones: the node route decides them.
      const nodeOwn = String(id).startsWith("run:") || String(id).startsWith("plan:");
      const canvas = nodeOwn ? { ok: false, status: 404 } : await doFetch(`/canvas/approvals/${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (canvas.ok) {
        msg.approval = { ...msg.approval, state, decided_at: new Date().toISOString() };
        msg.text = decidedText(msg, state);
        if (decision === "approve") liveUntil = Math.max(liveUntil, nowMs() + LIVE_HOLD_MS);
      } else if (canvas.status !== 404 && canvas.status !== 405 && canvas.status !== 501) {
        const errBody = await canvas.json().catch(() => null);
        errorLine.textContent = errBody?.error?.message ?? errBody?.message ?? `HTTP ${canvas.status}`;
      } else {
        const res = await doFetch(`${base}/assist/approval`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ request_id: id, decision, ...(note ? { note } : {}) }),
        });
        if (!res.ok) {
          const errBody = await res.json().catch(() => null);
          errorLine.textContent = errBody?.error?.message ?? `HTTP ${res.status}`;
        } else {
          const data = await res.json().catch(() => null);
          const done = data?.state ?? state;
          msg.approval = { ...msg.approval, state: done, decided_at: data?.decided_at ?? new Date().toISOString(), ...(data?.decided_by ? { decided_by: data.decided_by } : {}) };
          msg.text = decidedText(msg, done);
          if (done === "approved" || decision === "approve") liveUntil = Math.max(liveUntil, nowMs() + LIVE_HOLD_MS);
        }
      }
    } catch (err) {
      errorLine.textContent = err?.message ?? String(err);
    }
    deciding.delete(id);
    draw();
    await pollApprovals();
  }

  // ---- R77: Voice (browser Silero VAD + SenseVoice STT, browser speechSynthesis TTS) ----
  let talking = false;
  let voiceMuted = false;
  let voiceCtrl = null;
  let pendingSpokenReply = false;
  let speakToken = 0;
  let speakingCount = 0;
  const warnedNoVoiceLangs = new Set();
  let lastAgentBusy = false;
  let lastToolStatus = null;

  const voiceHooks = {
    beforeSend: opts.voiceHooks?.beforeSend ?? opts.beforeSend ?? null,
    onReply: opts.voiceHooks?.onReply ?? opts.onReply ?? null,
    onAgentBusy: opts.voiceHooks?.onAgentBusy ?? opts.onAgentBusy ?? null,
    onToolStatus: opts.voiceHooks?.onToolStatus ?? opts.onToolStatus ?? null,
    onAnnouncement: opts.voiceHooks?.onAnnouncement ?? opts.onAnnouncement ?? null,
  };

  function emitAgentBusy(busy) {
    const next = Boolean(busy);
    if (next === lastAgentBusy) return;
    lastAgentBusy = next;
    try { voiceHooks.onAgentBusy?.(next); } catch {}
    try { voiceCtrl?.onAgentBusy?.(next); } catch {}
  }

  function emitToolStatus(name) {
    const next = name ? String(name) : null;
    if (next === lastToolStatus) return;
    lastToolStatus = next;
    try { voiceHooks.onToolStatus?.(next); } catch {}
    try { voiceCtrl?.onToolStatus?.(next); } catch {}
  }

  function emitReply(text) {
    if (!text) return;
    try { voiceHooks.onReply?.(text); } catch {}
    try { voiceCtrl?.onReply?.(text); } catch {}
  }

  function emitAnnouncement(text) {
    if (!text) return;
    try { voiceHooks.onAnnouncement?.(text); } catch {}
    try { voiceCtrl?.onAnnouncement?.(text); } catch {}
  }

  function applyBeforeSend(text) {
    let out = text;
    if (typeof voiceHooks.beforeSend === "function") {
      try { out = voiceHooks.beforeSend(out); } catch {}
    }
    if (typeof voiceCtrl?.beforeSend === "function") {
      try { out = voiceCtrl.beforeSend(out); } catch {}
    }
    return out;
  }

  function setVoiceUi(nextState, reason) {
    const labels = {
      listening: "Listening",
      "hearing you": "Listening",
      thinking: "Thinking",
      speaking: "Speaking",
      muted: "Muted",
    };
    const isError = nextState === "error";
    const text = isError ? String(reason || "Voice error") : (labels[nextState] ?? "");
    voiceStatus.dataset.voiceState = nextState || "off";
    voiceStatus.textContent = text;
    if (talking) {
      voiceRow.hidden = false;
      voiceStatus.hidden = !text;
      muteBtn.hidden = false;
    } else if (isError) {
      voiceRow.hidden = false;
      voiceStatus.hidden = false;
      muteBtn.hidden = true;
    } else {
      voiceRow.hidden = true;
      voiceStatus.hidden = true;
      muteBtn.hidden = true;
    }
  }

  function cancelSpeech() {
    speakToken += 1;
    speakingCount = 0;
    if (synth && typeof synth.cancel === "function") {
      try { synth.cancel(); } catch {}
    }
  }

  function speakReply(text) {
    const sentences = splitSentences(text);
    if (sentences.length === 0) {
      if (talking) setVoiceUi(voiceMuted ? "muted" : "listening");
      return;
    }
    const replyLang = detectReplyLang(text);
    const voices = synth && typeof synth.getVoices === "function" ? synth.getVoices() : [];
    const chosenVoice = pickBrowserVoice(voices, replyLang);
    if (!synth || typeof synth.speak !== "function" || !UtteranceCtor || !chosenVoice) {
      if (!warnedNoVoiceLangs.has(replyLang)) {
        warnedNoVoiceLangs.add(replyLang);
        const langLabel = replyLang === "zh" ? "Chinese" : "English";
        setVoiceUi("error", `No browser voice for ${langLabel} — showing text only`);
      } else if (talking) {
        setVoiceUi(voiceMuted ? "muted" : "listening");
      }
      return;
    }

    const token = ++speakToken;
    speakingCount = sentences.length;
    setVoiceUi("speaking");
    for (const sentence of sentences) {
      const u = new UtteranceCtor(sentence);
      u.lang = chosenVoice.lang || (replyLang === "zh" ? "zh-CN" : "en-US");
      u.voice = chosenVoice;
      const done = () => {
        if (token !== speakToken) return;
        speakingCount = Math.max(0, speakingCount - 1);
        if (speakingCount === 0 && talking) {
          setVoiceUi(voiceMuted ? "muted" : "listening");
        }
      };
      u.onend = done;
      u.onerror = done;
      synth.speak(u);
    }
  }

  function stopTalking() {
    talking = false;
    voiceMuted = false;
    pendingSpokenReply = false;
    cancelSpeech();
    talkBtn.textContent = "Talk";
    talkBtn.setAttribute("aria-pressed", "false");
    muteBtn.textContent = "Mute mic";
    muteBtn.setAttribute("aria-pressed", "false");
    try { voiceCtrl?.stop?.(); } catch {}
    setVoiceUi("off");
  }

  async function startTalking() {
    if (talking || closed) return;
    talking = true;
    voiceMuted = false;
    talkBtn.textContent = "Stop talking";
    talkBtn.setAttribute("aria-pressed", "true");
    muteBtn.textContent = "Mute mic";
    muteBtn.setAttribute("aria-pressed", "false");
    setVoiceUi("listening");

    if (!voiceCtrl) {
      const loc = win?.location;
      const proto = loc?.protocol === "https:" ? "wss:" : "ws:";
      const host = loc?.host || "127.0.0.1";
      const wsUrl = opts.voiceWsUrl ?? `${proto}//${host}${base}/voice`;
      const assetsBase = opts.voiceAssetsBase ?? `${base}/voice/assets`;
      const makeVoice = opts.createVoice ?? createVoice;
      voiceCtrl = makeVoice({
        doc,
        win,
        wsUrl,
        assetsBase,
        lang: "auto",
        onState: (nextState, reason) => {
          if (nextState === "error") {
            talking = false;
            voiceMuted = false;
            pendingSpokenReply = false;
            cancelSpeech();
            talkBtn.textContent = "Talk";
            talkBtn.setAttribute("aria-pressed", "false");
            setVoiceUi("error", reason);
            return;
          }
          if (!talking) return;
          if (nextState === "off") {
            stopTalking();
            return;
          }
          if (speakingCount > 0 && (nextState === "listening" || nextState === "muted")) return;
          setVoiceUi(nextState, reason);
        },
        onTranscript: (text) => {
          if (!talking || closed) return;
          const raw = String(text ?? "").trim();
          if (!raw) {
            setVoiceUi(voiceMuted ? "muted" : "listening");
            return;
          }
          const filtered = applyBeforeSend(raw);
          const finalText = String(filtered ?? "").trim();
          if (!finalText) {
            setVoiceUi(voiceMuted ? "muted" : "listening");
            return;
          }
          void submitPrompt(finalText, { spoken: true });
        },
      });
    }
    await voiceCtrl.start();
  }

  talkBtn.addEventListener("click", (ev) => {
    ev.preventDefault?.();
    if (talking) stopTalking();
    else void startTalking();
  });

  muteBtn.addEventListener("click", (ev) => {
    ev.preventDefault?.();
    if (!talking || !voiceCtrl) return;
    voiceMuted = !voiceMuted;
    muteBtn.textContent = voiceMuted ? "Unmute mic" : "Mute mic";
    muteBtn.setAttribute("aria-pressed", voiceMuted ? "true" : "false");
    voiceCtrl.mute(voiceMuted);
  });

  async function loadVoiceStatus() {
    if (!doFetch) {
      talkBtn.hidden = true;
      talkBtn.setAttribute("title", "Voice is not available");
      return;
    }
    try {
      const res = await doFetch(`${base}/voice/status`, { headers: { Accept: "application/json" } });
      if (!res.ok) {
        talkBtn.hidden = true;
        talkBtn.setAttribute("title", "Voice is not available");
        return;
      }
      const data = await res.json().catch(() => null);
      if (data?.available) {
        talkBtn.hidden = false;
        talkBtn.title = "";
        talkBtn.removeAttribute?.("title");
      } else {
        talkBtn.hidden = true;
        talkBtn.setAttribute("title", String(data?.reason || "Voice is not available"));
      }
    } catch {
      talkBtn.hidden = true;
      talkBtn.setAttribute("title", "Voice is not available");
    }
  }

  /** By time; R181: a question still waiting for its turn stays below everything that is already answered or running. */
  function sortMessages() {
    messages.sort((x, y) => (x?.queued ? 1 : 0) - (y?.queued ? 1 : 0) || String(x.at ?? "").localeCompare(String(y.at ?? "")));
  }

  /** R181: an answer goes right under its own question (before the next question), even when later questions were sent meanwhile. */
  function insertAnswer(question, msg) {
    const qi = messages.indexOf(question);
    if (qi < 0) {
      messages.push(msg);
      return;
    }
    let j = qi + 1;
    while (j < messages.length && messages[j]?.role !== "owner") j++;
    messages.splice(j, 0, msg);
  }

  /**
   * D85: returns the existing agent message for the same question turn if one already has `text`.
   * `question` is the preceding owner message (by msg_id or text) or null if before any owner message.
   */
  function findAgentReplyForQuestion(list, text, question) {
    if (typeof text !== "string") return null;
    let start = 0;
    if (question) {
      let qIdx = -1;
      for (let i = list.length - 1; i >= 0; i--) {
        const x = list[i];
        if (x?.role !== "owner") continue;
        if ((question.msg_id && x.msg_id === question.msg_id) || x.text === question.text) {
          qIdx = i;
          break;
        }
      }
      if (qIdx < 0) return null;
      start = qIdx + 1;
    }
    for (let i = start; i < list.length; i++) {
      const x = list[i];
      if (x?.role === "owner") break;
      if (x?.role === "agent" && !x.approval && x.text === text) return x;
    }
    return null;
  }

  /** Takes the approval messages of the server history into the log (new ones added, known ones updated). */
  async function applyAssistPoll(data) {
    if (closed) return;
    try {
      const chatSession = typeof data?.session_id === "string" && data.session_id ? data.session_id : null;
      let cleared = false;
      if (chatSession) {
        if (seenChatSession && seenChatSession !== chatSession && messages.length > 0) {
          messages = [];
          cleared = true;
        }
        seenChatSession = chatSession;
      }
      missionLive = data?.live === true;
      const fresh = Array.isArray(data?.messages) ? data.messages.filter((m) => m?.approval) : [];
      const chatData = screen === "operate" && missionId ? await fetchMissionChat() : undefined;
      for (const m of orderRowMessagesFromData(chatData ?? null, fresh)) fresh.push(m);
      let changed = cleared;
      const rw = data?.working === true && !waiting;
      if (rw !== remoteWorking) {
        remoteWorking = rw;
        changed = true;
      }
      // R124: the live step lines come on this same poll (the server sends them only while the agent works)
      const nextSteps = Array.isArray(data?.steps) ? data.steps : [];
      if (nextSteps.length !== liveSteps.length || nextSteps[nextSteps.length - 1]?.text !== liveSteps[liveSteps.length - 1]?.text) {
        liveSteps = nextSteps;
        changed = true;
      }
      emitAgentBusy(waiting || remoteWorking);
      if (data && "tool" in data) emitToolStatus(data.tool);
      // R44: lines another screen (or the agent) added show here without a reload; ours keep their place
      const rest = Array.isArray(data?.messages) ? data.messages.filter((m) => m?.msg_id && !m.approval) : [];
      let lastOwner = null;
      for (const m of rest) {
        if (missionLineHidden(m)) continue;
        if (m.role === "owner") lastOwner = m;
        const known = messages.find((x) => x.msg_id === m.msg_id);
        if (known) {
          // R124: the steps of a finished answer arrive with the history; the line folds as soon as they do
          if (Array.isArray(m.steps) && m.steps.length > 0 && !(known.steps?.length >= m.steps.length)) {
            known.steps = m.steps;
            changed = true;
          }
          continue;
        }
        const mine = m.role === "owner" ? messages.find((x) => String(x.msg_id).startsWith("local-") && x.text === m.text) : null;
        if (mine) {
          mine.msg_id = m.msg_id;
          // R181: a message that waited for its turn takes the time its turn started, so it sits under the answer before it
          if (m.at && m.at !== mine.at) {
            mine.at = m.at;
            changed = true;
          }
          // its line is in the server's chat: its turn has started, it no longer waits
          if (mine.queued) {
            mine.queued = false;
            changed = true;
          }
          continue;
        }
        if (m.role === "agent" && !m.mission_line) {
          const dup = findAgentReplyForQuestion(messages, m.text, lastOwner);
          if (dup) {
            dup.msg_id = m.msg_id;
            if (Array.isArray(m.steps) && m.steps.length > 0) dup.steps = m.steps;
            changed = true;
            continue;
          }
        }
        messages.push(m);
        changed = true;
        if (m.kind === "announcement" || m.announcement) {
          emitAnnouncement(m.text);
        } else if (m.role === "agent" && m.text && !m.mission_line) {
          // R165: a mission line is shown, never read aloud or counted as the helper's reply
          emitReply(m.text);
          if (talking && pendingSpokenReply) {
            pendingSpokenReply = false;
            speakReply(m.text);
          }
        }
      }
      if (changed) sortMessages();
      for (const m of fresh) {
        const i = messages.findIndex((x) => x.msg_id === m.msg_id);
        if (i < 0) {
          messages.push(m);
          changed = true;
        } else if (messages[i].approval?.state !== m.approval.state || messages[i].text !== m.text || (m.approval.state !== "pending" && messages[i].approval?.decided_by !== m.approval.decided_by)) {
          // the owner just decided here: a poll that still reads the old pending row must not bring the buttons back
          if (m.approval.state === "pending" && messages[i].approval?.state && messages[i].approval.state !== "pending") continue;
          messages[i] = m;
          changed = true;
        }
      }
      if (await pollAgent(chatData)) changed = true;
      // R113k: the countdown under an open approval changes by itself; redraw when its words (or the end of it) change
      const noteSig = messages.filter((m) => m?.approval).map((m) => approvalNote(m.approval, nowMs())).join("|");
      if (noteSig !== lastNoteSig) {
        lastNoteSig = noteSig;
        changed = true;
      }
      if (changed) draw();
    } catch {
      // the next poll tries again
    }
    if (nowMs() - lastAgentsAt >= agentsPollMs) void loadAgents(true);
  }

  async function pollApprovals() {
    if (!doFetch || closed || pollInFlight || doc?.visibilityState === "hidden") return;
    pollInFlight = true;
    try {
      const res = await doFetch(buildAssistUrl(base, screen, missionId, customSessionId), { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const data = await res.json();
      await applyAssistPoll(data);
    } catch {
      // the next poll tries again
    } finally {
      pollInFlight = false;
    }
    schedulePoll();
  }

  function currentPollIntervalMs() {
    if (closed || !pollMs || !doFetch) return 0;
    const now = nowMs();
    // R113k: an approval that ended (answered, ran out of time, stopped) keeps nothing polling fast
    const open = messages.filter((m) => approvalIsOpen(m?.approval, now));
    const pending = open.length > 0;
    // D13: after a plan approval or Start succeeds, keep polling at livePollMs for 150 s even if server live is false
    const live = missionLive || liveUntil > now;
    if (!waiting && !remoteWorking && !pending && !talkTo && !idlePollMs && !live) return 0;
    const ms = waiting || remoteWorking || pending || talkTo ? pollMs : live ? Math.min(livePollMs, idlePollMs || livePollMs) : idlePollMs;
    // R113k: with an approval open longer than 1 minute the panel asks at most every 5 s
    const longOpen = open.some((m) => now - Date.parse(m.at) > APPROVAL_SLOW_AFTER_MS);
    return longOpen ? Math.max(ms, APPROVAL_SLOW_POLL_MS) : ms;
  }

  const onVisibility = () => {
    if (!closed && doc?.visibilityState !== "hidden" && currentPollIntervalMs() > 0) {
      void pollApprovals();
    }
  };
  if (!opts.feed && doc?.addEventListener) {
    doc.addEventListener("visibilitychange", onVisibility);
  }

  function schedulePoll() {
    if (closed || !pollMs || !doFetch) return;
    if (opts.feed) {
      if (unsubPoll) return;
      unsubPoll = opts.feed.subscribe({
        key: `${base}:assist:${screen}:${missionId}`,
        getUrl: () => buildAssistUrl(base, screen, missionId, customSessionId),
        getIntervalMs: currentPollIntervalMs,
        fetch: doFetch,
        onData: (data) => void applyAssistPoll(data),
      });
      return;
    }
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    const ms = currentPollIntervalMs();
    if (!ms || doc?.visibilityState === "hidden") return;
    pollTimer = setTimeout(() => {
      pollTimer = null;
      void pollApprovals();
    }, ms);
    pollTimer?.unref?.();
  }

  /** The message text right after the owner's click (the next poll brings the server's own wording). */
  function decidedText(msg, state) {
    if (msg.approval?.late) return msg.text;
    // R148(b): an approved plan keeps every step in the chat, marked with the time it was approved (the server's text says the same)
    if (msg.approval?.kind === "plan" && state === "approved" && msg.approval.summary) {
      const t = clock(msg.approval.decided_at);
      return `Approved${t ? ` at ${t}` : ""}. Running now.\n\n${String(msg.approval.summary).replace(/\s*\.+\s*$/, "")}`;
    }
    return orderText(state, msg.approval?.summary || msg.approval?.label || "this", msg.approval?.stopped === true);
  }

  function orderText(state, what, stopped = false) {
    return state === "pending" ? `I need your approval to do this: ${what}.`
      : state === "approved" ? `Approved: ${what}.`
      : state === "denied" ? `Denied: ${what}. I did not run it.`
      : state === "changed" ? `Changing the plan: ${what}.` // R112c review: a plan the owner asked to change
      : state === "cancelled" ? (stopped ? `Stopped: ${what}. I did not run it.` : `Cancelled: ${what}. Nothing was run.`)
      : state === "expired" || state === "timeout" ? `Ran out of time: ${what}. Nobody answered, so I did not do it.`
      : `The approval expired before it was used, so I did not run: ${what}.`;
  }

  async function fetchMissionChat() {
    if (!missionId || !doFetch) return null;
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, { headers: { Accept: "application/json" } });
      if (!res.ok) return null;
      return await res.json();
    } catch {
      return null;
    }
  }

  /** The mission's order-card rows as chat approvals (the same request ids the Plan & approvals drawer decides). */
  function orderRowMessagesFromData(data, known) {
    if (!data) return [];
    const list = Array.isArray(data) ? data : Array.isArray(data?.messages) ? data.messages : [];
    const have = new Set([...known, ...messages.filter((m) => !String(m?.msg_id).startsWith("ord-"))].map((m) => m?.approval?.request_id).filter(Boolean));
    const out = [];
    for (const card of list) {
      if (!String(card?.msg_id ?? "").startsWith("order:") || !Array.isArray(card.rows)) continue;
      for (const r of card.rows) {
        if (!r?.request_id || have.has(r.request_id)) continue;
        const state = ["pending", "approved", "denied", "expired"].includes(r.state) ? r.state : "pending";
        const deadline = Date.parse(r.expires_at ?? "") || 0;
        const what = typeof r.what === "string" && r.what !== "" && !r.what.startsWith("sha256:") ? r.what : "a click or typing in the app on the minion";
        const text = orderText(state, what);
        out.push({
          msg_id: `ord-${r.request_id}`,
          role: "agent",
          text,
          at: card.at ?? new Date().toISOString(),
          approval: { request_id: r.request_id, state, label: "", summary: what, kind: "", wait_s: 120, deadline, ...(r.node ? { node: r.node } : {}) },
        });
      }
    }
    return out;
  }

  // ---- R45: Talk to ----
  function agentLabel(a) {
    return `${a.name}: ${a.title} (${a.running ? "running" : a.state})`;
  }

  // The minion page mounts this panel with no mission: the agents are this machine's own tasks (GET minion/agents) and an
  // instruction goes to POST minion/steer. On the overlord a missing mission just hides the picker (that route answers 404).
  let minionAgents = false;
  const talkReady = () => !!missionId || minionAgents || assistTargets.length > 0 || (talkList?.length ?? 0) > 0;

  const targetLabel = (t) => (t.kind === "mission" ? "Mission agent" : friendly(t.label ?? t.name));
  const selectedOffline = () =>
    !!talkTo?.assist && talkTo.kind === "machine" && (talkList ? !talkList.some((e) => e.kind === "machine" && e.to === talkTo.to && e.online) : !assistTargets.some((t) => t.to === talkTo.to));
  /** R193: the name of the chat shown now: the mission's, else the Overlord's. */
  function chatName() {
    return missionId ? missionLabel || "Mission" : plainName(talkList?.find((e) => e.kind === "overlord")?.name, OVERLORD);
  }

  function offlineBanner() {
    const b = node(doc, "div", "at-banner");
    b.setAttribute("role", "status");
    b.append(node(doc, "span", "", `${targetLabel(talkTo)} went offline — messages can't reach it; its replies stop until it's back. `));
    const link = node(doc, "button", "at-switch", "Switch to helper");
    link.type = "button";
    link.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      pickTalk(null);
      draw();
    });
    b.append(link);
    return b;
  }

  /**
   * v1.1.1 D18 (R193, Cheng 10 Dec: "the agent chat should have overlord, the mission chats (one for each mission that not yet achieve or
   * deleted), the other machine agents chat."): ONE pull-down 'Talk to' with exactly those entries, each by its plain name (no id in a label
   * or a tooltip, no task entries: the Task agents group of old runs is gone). A mission entry opens that mission's chat (its history, its
   * step lines; a message there goes to it); Overlord is the chat with no mission; a machine entry talks to that machine's own agent.
   */
  function drawTalkList() {
    const missions = talkList.filter((e) => e.kind === "mission" && typeof e.mission_id === "string" && e.mission_id);
    const machines = talkList.filter((e) => e.kind === "machine" && typeof e.to === "string" && e.to);
    const opt = (value, text, disabled = false) => {
      const o = node(doc, "option", "", text);
      o.value = value;
      if (disabled) o.disabled = true;
      return o;
    };
    const opts = [opt("overlord", plainName(talkList.find((e) => e.kind === "overlord")?.name, OVERLORD))];
    // the page's own mission stays shown by its name when the list has it not (achieved, or not loaded yet): the chat shown is that one
    if (missionId && !missions.some((e) => e.mission_id === missionId)) opts.push(opt(`mission:${missionId}`, missionLabel || "This mission"));
    for (const e of missions) opts.push(opt(`mission:${e.mission_id}`, plainName(e.name, "Unnamed mission")));
    for (const e of machines) opts.push(opt(e.to, e.online ? plainName(e.name, UNNAMED) : `${plainName(e.name, UNNAMED)} - offline`, !e.online));
    // R62: a picked machine that left the list stays shown (offline) with the banner
    const keptMachine = talkTo?.assist && talkTo.kind === "machine" && !machines.some((e) => e.to === talkTo.to) ? talkTo : null;
    if (keptMachine) opts.push(opt(keptMachine.to, `${plainName(keptMachine.label ?? keptMachine.name, UNNAMED)} - offline`, true));
    const currentVal = talkTo?.assist && talkTo.kind === "machine" ? talkTo.to : missionId ? `mission:${missionId}` : "overlord";
    const sel = node(doc, "select", "at-select");
    sel.setAttribute("aria-label", "Talk to");
    sel.append(...opts);
    sel.value = currentVal;
    sel.addEventListener("change", () => {
      const v = String(sel.value);
      if (v === "overlord") {
        if (missionId) void openChat("", "");
        else pickTalk(null);
      } else if (v.startsWith("mission:")) {
        const id = v.slice("mission:".length);
        if (id === missionId) pickTalk(null);
        else void openChat(id, missions.find((e) => e.mission_id === id)?.name ?? "");
      } else {
        const e = machines.find((x) => x.to === v);
        if (!e || !e.online) return;
        const name = plainName(e.name, UNNAMED);
        pickTalk({ to: e.to, name, label: name, kind: "machine", assist: true, online: true });
      }
    });
    const f = node(doc, "label", "at-field");
    f.append(node(doc, "span", "at-field-label", "Talk to"), sel);
    const sig = JSON.stringify(["r193", currentVal, opts.map((o) => [o.value, o.textContent, o.disabled])]);
    // R59: a poll that changes nothing never rebuilds the pull-down (it snapped an open list shut)
    if (talkRow.dataset?.sig !== sig || !talkRow.querySelector?.(".at-select")) {
      talkRow.replaceChildren(f);
      if (talkRow.dataset) talkRow.dataset.sig = sig;
    }
    talkRow.hidden = false;
    talkHint.hidden = true;
    talkHint.textContent = "";
    drawMentionHint();
  }

  function drawTalk() {
    if (!talkReady()) {
      talkRow.hidden = true;
      talkRow.replaceChildren();
      talkHint.hidden = true;
      talkHint.textContent = "";
      drawMentionHint();
      return;
    }
    if (talkList) return drawTalkList();
    const mission = assistTargets.filter((t) => t.kind === "mission");
    const online = assistTargets.filter((t) => t.kind !== "mission");
    // R62: the owner's choice stays visible when a refresh returns a list without it (shown offline / kept as is)
    const keptMachine = talkTo?.assist && talkTo.kind === "machine" && ![...online, ...offlineTargets].some((t) => t.to === talkTo.to) ? talkTo : null;
    const keptMission = talkTo?.assist && talkTo.kind === "mission" && !mission.some((t) => t.to === talkTo.to) ? talkTo : null;
    if (keptMission) mission.push(keptMission);
    const hasMachines = online.length + offlineTargets.length > 0 || !!keptMachine;
    if (!missionId && !hasMachines && mission.length === 0) {
      // the minion page: only this machine's helper, one selected pill
      const pill = node(doc, "span", "btn assist-talk-chip at-opt sel assist-talk-on", "Chat agent ✓");
      pill.setAttribute("aria-label", "Talking to Chat agent");
      talkRow.replaceChildren(pill);
      if (talkRow.dataset) talkRow.dataset.sig = "";
    } else {
      // R89: ONE native pull-down labelled 'Talk to', every entry '<agent name> (<machine name>)'
      const opt = (value, text, tip, disabled = false) => {
        const o = node(doc, "option", "", text);
        o.value = value;
        if (tip) o.setAttribute("title", tip);
        if (disabled) o.disabled = true;
        return o;
      };
      const formatEntry = (agent, machine) => {
        const a = String(agent || "Chat agent").trim() || "Chat agent";
        const m = String(machine || "").trim();
        return m ? `${a} (${m})` : a;
      };
      const rawOverlordMachine = String(overlordInfo?.machine_name || mission.find((t) => t.machine_name)?.machine_name || "").trim();
      const overlordMachine = rawOverlordMachine ? friendly(rawOverlordMachine) : "";
      const currentVal = talkTo?.assist && talkTo.kind === "machine"
        ? talkTo.to
        : talkTo?.assist && talkTo.kind === "mission"
          ? "mission"
          : talkTo
            ? `task:${talkTo.to}`
            : "helper";
      const sel = node(doc, "select", "at-select");
      sel.setAttribute("aria-label", "Talk to");
      const opts = [opt("helper", formatEntry(overlordInfo?.agent_name, overlordMachine))];
      for (const t of mission) {
        const m = String(t.machine_name || "").trim();
        const label = formatEntry(t.agent_name || targetLabel(t), m ? friendly(m) : overlordMachine);
        opts.push(opt("mission", t.recommended ? `${label} (recommended)` : label));
      }
      for (const t of online) {
        opts.push(opt(t.to, formatEntry(t.agent_name, targetLabel(t)), t.node));
      }
      for (const t of offlineTargets) {
        opts.push(opt(t.to, `${formatEntry(t.agent_name, targetLabel(t))} - offline`, t.node, true));
      }
      if (keptMachine) {
        opts.push(opt(keptMachine.to, `${formatEntry(keptMachine.agent_name, targetLabel(keptMachine))} - offline`, keptMachine.node, true));
      }
      sel.append(...opts);
      const taskOpts = [];
      if (agentList.length) {
        const g = node(doc, "optgroup", "at-optgroup");
        g.setAttribute("label", "Task agents");
        for (const a of agentList) {
          const m = a.machine_name
            ? friendly(a.machine_name)
            : a.machine === "main"
              ? (overlordMachine || "main machine")
              : a.node
                ? labelOfNode(a.node) !== UNNAMED ? labelOfNode(a.node) : friendly(a.node)
                : friendly(a.name);
          const ag = typeof a.agent_name === "string" && a.agent_name.trim()
            ? friendly(a.agent_name.trim())
            : typeof a.name === "string" && a.name.trim() && a.name !== a.node && a.name !== a.machine_name && a.name !== "main machine" && a.name !== "not started yet"
              ? friendly(a.name.trim())
              : "Chat agent";
          const o = opt(`task:${a.to}`, `${formatEntry(ag, m)} - ${a.running ? "running" : a.state}`, a.title);
          taskOpts.push(o);
        }
        g.append(...taskOpts);
        sel.append(g);
      }
      sel.value = currentVal;
      sel.addEventListener("change", () => {
        const v = String(sel.value);
        if (v === "helper") pickTalk(null);
        else if (v === "mission") pickTalk({ ...mission[0], assist: true });
        else if (v.startsWith("task:")) pickTalk(agentList.find((a) => `task:${a.to}` === v) ?? null);
        else {
          const t = [...online, ...offlineTargets].find((x) => x.to === v);
          if (!t || offlineTargets.includes(t)) return;
          pickTalk({ ...t, assist: true });
        }
      });
      const field = (label, el) => {
        const f = node(doc, "label", "at-field");
        f.append(node(doc, "span", "at-field-label", label), el);
        return f;
      };
      const allOpts = [...opts, ...taskOpts];
      const sig = JSON.stringify([currentVal, allOpts.map((o) => [o.value, o.textContent, o.disabled, o.parentNode?.getAttribute?.("label") ?? ""])]);
      // R59 fix: a poll that changes nothing must not rebuild the pull-down (it snapped an open list shut)
      if (talkRow.dataset?.sig !== sig || !talkRow.querySelector?.(".at-select")) {
        talkRow.replaceChildren(field("Talk to", sel));
        if (talkRow.dataset) talkRow.dataset.sig = sig;
      }
    }
    talkRow.hidden = false;
    talkHint.textContent = agentList.length === 0 && missionId ? TALK_EMPTY_HINT : "";
    talkHint.hidden = !(agentList.length === 0 && missionId);
    drawMentionHint();
  }

  function drawMentionHint() {
    const handles = assistTargets.filter((t) => t.kind === "machine").slice(0, 2).map((t) => `@${handleOf(targetLabel(t))}`);
    if (!doFetch || (!missionId && assistTargets.length === 0)) {
      mentionHint.hidden = true;
      return;
    }
    const codes = (handles.length ? handles : ["@name"]).flatMap((h, i) => (i ? [node(doc, "span", "at-sep", " · "), node(doc, "code", "", h)] : [node(doc, "code", "", h)]));
    mentionHint.replaceChildren(node(doc, "span", "", "Type @ to mention a machine: "), ...codes, node(doc, "span", "", " …"));
    mentionHint.hidden = false;
  }

  async function loadTargets() {
    if (!doFetch) return;
    const forMission = missionId;
    try {
      const res = await doFetch(`${base}/assist/talk${missionId ? `?mission_id=${encodeURIComponent(missionId)}` : ""}`, { headers: { Accept: "application/json" } });
      if (forMission !== missionId || !res.ok) return;
      const data = await res.json();
      overlordInfo = data?.overlord && typeof data.overlord === "object" ? data.overlord : null;
      assistTargets = (Array.isArray(data?.targets) ? data.targets : []).filter((t) => typeof t?.to === "string" && t.to !== "" && typeof t?.name === "string");
      offlineTargets = (Array.isArray(data?.offline) ? data.offline : []).filter((t) => typeof t?.to === "string" && t.to !== "" && typeof t?.name === "string");
      // R193: the Talk to list, when the node sends it (the overlord); kinds other than the three are never drawn
      talkList = Array.isArray(data?.talk) ? data.talk.filter((e) => ["overlord", "mission", "machine"].includes(e?.kind) && typeof e?.name === "string") : null;
      if (missionId && talkList) {
        const shown = talkList.find((e) => e.kind === "mission" && e.mission_id === missionId);
        if (shown?.name) missionLabel = String(shown.name).trim();
      }
      // R62: the owner's choice is never dropped by a refresh; a machine missing from both lists shows the offline banner
      if (selectedOffline() !== bannerShown) draw();
    } catch {
      // keep the list we have
    }
  }

  function pickTalk(agent) {
    talkTo = agent;
    offerResume = null;
    resumeRow.hidden = true;
    errorLine.textContent = "";
    input.placeholder = agent?.assist ? `Message ${targetLabel(agent)}…` : agent ? `Tell ${friendly(agent.name)} what to do…` : "Ask how to fill this in…";
    drawTalk();
    if (agent) {
      lastAgentsAt = -Infinity;
      void pollApprovals();
    }
  }

  async function loadAgents(quiet) {
    lastAgentsAt = nowMs();
    await loadTargets();
    if (!doFetch || (!missionId && screen !== "operate")) return drawTalk();
    const forMission = missionId;
    try {
      const res = await doFetch(missionId ? `${base}/${encodeURIComponent(missionId)}/chat/agents` : `${base}/minion/agents`, { headers: { Accept: "application/json" } });
      if (forMission !== missionId) return drawTalk();
      if (!res.ok) {
        if (!missionId) minionAgents = false;
        return drawTalk();
      }
      if (!missionId) minionAgents = true;
      const data = await res.json();
      agentList = (Array.isArray(data?.agents) ? data.agents : []).filter((a) => typeof a?.to === "string" && a.to !== "");
      if (talkTo) {
        const fresh = agentList.find((a) => a.to === talkTo.to);
        if (fresh) talkTo = fresh;
      }
    } catch {
      // keep the list we have
    }
    drawTalk();
  }

  /** The chosen agent's replies and progress lines from the mission chat, shown under its name. Returns whether any is new. */
  async function pollAgent(prefetchedChat = undefined) {
    if (!talkTo || talkTo.assist || !doFetch) return false;
    if (!missionId) {
      // minion page: no thread of replies here, keep the agent's state fresh
      if (nowMs() - lastAgentsAt >= agentsPollMs) await loadAgents(true);
      return false;
    }
    try {
      const data = prefetchedChat !== undefined ? prefetchedChat : await fetchMissionChat();
      const list = Array.isArray(data) ? data : [];
      let changed = false;
      for (const m of list) {
        if (!m?.msg_id || m.refs?.task_id !== talkTo.task_id || String(m.from ?? "").startsWith("human:") || !m.text) continue;
        const id = `agent:${m.msg_id}`;
        if (messages.some((x) => x.msg_id === id)) continue;
        messages.push({ msg_id: id, role: "agent", agentName: talkTo.name, text: m.text, at: m.at ?? "" });
        changed = true;
        emitReply(m.text);
        if (talking && pendingSpokenReply) {
          pendingSpokenReply = false;
          speakReply(m.text);
        }
      }
      return changed;
    } catch {
      return false;
    }
  }

  async function sendToTask(text, resume, spoken = false) {
    const agent = talkTo;
    errorLine.textContent = "";
    resumeRow.hidden = true;
    offerResume = null;
    if (!resume) messages.push({ msg_id: `local-${Date.now()}`, role: "owner", text, ...(spoken ? { spoken: true } : {}), at: new Date().toISOString() });
    draw();
    try {
      const res = await (missionId
        ? doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ text, to: agent.to, ...(resume ? { resume: true } : {}) }),
          })
        : doFetch(`${base}/minion/steer`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ task_id: agent.task_id, text }),
          }));
      sending = false;
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        const msg = errBody?.error?.message ?? errBody?.message ?? `HTTP ${res.status}`;
        if (res.status === 409) {
          // plain message in the chat, with the offer to start it again
          messages.push({ msg_id: `nr-${Date.now()}`, role: "agent", agentName: agent.name, text: msg, at: new Date().toISOString() });
          if (!missionId) {
            offerResume = null; // starting a task again is done from the Operation page
            setStatus("error");
            return;
          }
          offerResume = { text, agent };
          const btn = node(doc, "button", "btn assist-resume-btn", `Start ${agent.name} again`);
          btn.type = "button";
          btn.addEventListener("click", (ev) => {
            ev.preventDefault?.();
            const o = offerResume;
            if (o) void sendToTask(o.text, true);
          });
          resumeRow.replaceChildren(btn);
          resumeRow.hidden = false;
        } else {
          errorLine.textContent = msg;
        }
        setStatus("error");
      } else {
        if (!spoken) {
          input.value = "";
          resizeInput();
        }
        setStatus("ok");
        if (resume) liveUntil = Math.max(liveUntil, nowMs() + LIVE_HOLD_MS);
        messages.push({ msg_id: `sent-${Date.now()}`, role: "agent", agentName: agent.name, text: resume ? `started again and sent to ${agent.name}` : `sent to ${agent.name}`, at: new Date().toISOString() });
        void loadAgents(true);
        schedulePoll();
      }
    } catch (err) {
      sending = false;
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
    }
    draw();
  }

  async function refresh() {
    if (!doFetch) {
      messages = [...(SAMPLE_MESSAGES[screen] ?? SAMPLE_MESSAGES.mission)];
      sampleTag.hidden = false;
      draw();
      return;
    }
    try {
      const res = await doFetch(buildAssistUrl(base, screen, missionId, customSessionId), {
        headers: { Accept: "application/json" },
      });
      if (res.status === 404) {
        messages = [...(SAMPLE_MESSAGES[screen] ?? SAMPLE_MESSAGES.mission)];
        sampleTag.hidden = false;
        setStatus("ok");
        draw();
        return;
      }
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        const code = errBody?.error?.code;
        const msg = errBody?.error?.message ?? `HTTP ${res.status}`;
        const err = new Error(msg);
        if (code) err.code = code;
        throw err;
      }
      const data = await res.json();
      messages = (Array.isArray(data?.messages) ? data.messages : []).filter((m) => !missionLineHidden(m));
      missionLive = data?.live === true;
      if (typeof data?.session_id === "string" && data.session_id) seenChatSession = data.session_id; // D101
      if (screen === "operate" && missionId) {
        messages.push(...orderRowMessagesFromData(await fetchMissionChat(), messages));
      }
      schedulePoll();
      if (Array.isArray(data?.suggestions)) {
        renderSuggestions(data.suggestions);
      }
      sampleTag.hidden = true;
      errorLine.textContent = "";
      setStatus("ok");
      draw();
    } catch (err) {
      if (err?.name === "TypeError" || err?.code === "ECONNREFUSED") {
        messages = [...(SAMPLE_MESSAGES[screen] ?? SAMPLE_MESSAGES.mission)];
        sampleTag.hidden = false;
        setStatus("ok");
        draw();
        return;
      }
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
      draw();
    }
  }


  // "@" picks an agent (card t_1d2384f4): the board's minions, fetched once per open and cached for MINION_TTL_MS.
  let minionCache = { at: 0, mission: "", list: [] };
  let mentionItems = [];
  let mentionIdx = 0;

  async function loadMinions() {
    if (!doFetch || !missionId) return [];
    const now = Date.now();
    if (minionCache.mission === missionId && now - minionCache.at < MINION_TTL_MS) return minionCache.list;
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/kanban`, { headers: { Accept: "application/json" } });
      if (!res.ok) return minionCache.mission === missionId ? minionCache.list : [];
      const data = await res.json();
      const list = (Array.isArray(data?.minions) ? data.minions : []).filter((m) => typeof m?.minion === "string" && m.minion !== "");
      minionCache = { at: now, mission: missionId, list };
      return list;
    } catch {
      return minionCache.mission === missionId ? minionCache.list : [];
    }
  }

  function mentionQuery() {
    const caret = typeof input.selectionStart === "number" ? input.selectionStart : (input.value ?? "").length;
    const m = /(^|\s)@([^\s@]*)$/.exec((input.value ?? "").slice(0, caret));
    return m ? { prefix: m[2], start: caret - m[2].length - 1, caret } : null;
  }

  function closeMentions() {
    mentionItems = [];
    mentionList.replaceChildren();
    mentionList.hidden = true;
    input.setAttribute("aria-expanded", "false");
  }

  function drawMentions() {
    if (mentionItems.length === 0) return closeMentions();
    const rows = mentionItems.map((m, i) => {
      const li = node(doc, "li", "assist-mention-option");
      li.setAttribute("role", "option");
      li.setAttribute("aria-selected", i === mentionIdx ? "true" : "false");
      if (i === mentionIdx) li.classList.add("assist-mention-active");
      li.append(node(doc, "span", m.online ? "assist-mention-dot assist-mention-on" : "assist-mention-dot", "●"));
      const idEl = node(doc, "span", "assist-mention-id", m.label);
      if (m.raw) idEl.setAttribute("title", m.raw);
      li.append(idEl);
      const task = m.job ?? (m.current_task ? (typeof m.current_task === "string" ? m.current_task : m.current_task.title ?? m.current_task.id ?? "") : "");
      li.append(node(doc, "span", "assist-mention-task", task ? String(task) : "idle"));
      li.addEventListener("mousedown", (ev) => ev.preventDefault?.());
      li.addEventListener("click", (ev) => {
        ev.preventDefault?.();
        pickMention(i);
      });
      return li;
    });
    mentionList.replaceChildren(...rows);
    mentionList.hidden = false;
    input.setAttribute("aria-expanded", "true");
  }

  async function updateMentions() {
    const q = mentionQuery();
    if (!q || (!missionId && assistTargets.length === 0) || !doFetch) return closeMentions();
    const list = await loadMinions();
    const now = mentionQuery();
    if (!now) return closeMentions();
    // R57: machines by their friendly name first; a board minion that is one of them is not listed twice
    const machines = assistTargets.filter((t) => t.kind === "machine").map((t) => ({ minion: t.node, handle: handleOf(targetLabel(t)), label: targetLabel(t), raw: t.node, online: true, job: t.job || "idle" }));
    const known = new Set(machines.map((m) => m.minion));
    const boards = list.filter((m) => !known.has(m.minion)).map((m) => ({ ...m, handle: m.minion, label: friendly(m.name ?? m.minion), raw: m.minion }));
    const pre = now.prefix.toLowerCase();
    mentionItems = [...machines, ...boards].filter((m) => m.handle.toLowerCase().startsWith(pre));
    mentionIdx = 0;
    drawMentions();
  }

  function pickMention(i) {
    const m = mentionItems[i];
    const q = mentionQuery();
    if (!m || !q) return;
    const v = input.value ?? "";
    input.value = `${v.slice(0, q.start)}@${m.handle} ${v.slice(q.caret)}`;
    closeMentions();
    resizeInput();
    input.focus?.();
  }

  /** "@<id> text" for a known minion of a selected mission: the board chat route, not /assist. */
  async function agentTarget(text) {
    const m = /^@([^\s@]+)\s+([\s\S]+)$/.exec(text);
    if (!m || !missionId) return null;
    const known = (await loadMinions()).some((x) => x.minion === m[1]);
    return known ? { id: m[1], rest: m[2].trim() } : null;
  }

  async function sendToAgent(text, target, spoken = false) {
    errorLine.textContent = "";
    messages.push({ msg_id: `local-${Date.now()}`, role: "owner", text, ...(spoken ? { spoken: true } : {}), at: new Date().toISOString() });
    draw();
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(missionId)}/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: target.rest, to: `minion:${target.id}` }),
      });
      sending = false;
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        errorLine.textContent = errBody?.error?.message ?? errBody?.message ?? `HTTP ${res.status}`;
        setStatus("error");
      } else {
        if (!spoken) {
          input.value = "";
          resizeInput();
        }
        setStatus("ok");
        messages.push({ msg_id: `sent-${Date.now()}`, role: "agent", text: `sent to @${target.id}`, at: new Date().toISOString() });
      }
    } catch (err) {
      sending = false;
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
    }
    draw();
  }

  let chatGeneration = 0;

  function slashQuery() {
    const m = /^\/([a-z]*)$/i.exec((input.value ?? "").trim());
    return m ? m[1].toLowerCase() : null;
  }
  let slashItems = [];
  let slashIdx = 0;
  function closeSlash() {
    slashItems = [];
    slashList.replaceChildren();
    slashList.hidden = true;
  }
  function drawSlash() {
    if (slashItems.length === 0) return closeSlash();
    slashList.replaceChildren(
      ...slashItems.map((c, i) => {
        const li = node(doc, "li", "assist-mention-option");
        li.setAttribute("role", "option");
        li.setAttribute("aria-selected", i === slashIdx ? "true" : "false");
        if (i === slashIdx) li.classList.add("assist-mention-active");
        li.append(node(doc, "span", "assist-mention-id", c.usage), node(doc, "span", "assist-mention-task", c.line));
        li.addEventListener("mousedown", (ev) => ev.preventDefault?.());
        li.addEventListener("click", (ev) => {
          ev.preventDefault?.();
          pickSlash(i);
        });
        return li;
      }),
    );
    slashList.hidden = false;
  }
  function updateSlash() {
    const q = slashQuery();
    slashItems = q === null ? [] : CHAT_COMMANDS.filter((c) => c.name.startsWith(q));
    slashIdx = 0;
    drawSlash();
  }
  function pickSlash(i) {
    const c = slashItems[i];
    if (!c) return;
    input.value = `/${c.name} `;
    closeSlash();
    resizeInput();
    input.focus?.();
  }

  /** /new, /stop, /steer, /btw (R123). Answered at once, whatever the agent is doing. */
  async function runChatCmd(cmd) {
    closeSlash();
    errorLine.textContent = "";
    if (cmd.name === "new") {
      input.value = "";
      resizeInput();
      await newChat();
      return;
    }
    if (cmd.name === "verbose") {
      // R124: a local setting, never sent to the agent
      input.value = "";
      resizeInput();
      const word = cmd.arg.toLowerCase();
      let say;
      if (word === "on" || word === "off") {
        say = word === "on" ? "Steps are on. You will see what I am doing while I work." : "Steps are off. You will only see my answers.";
        storeSet(verboseKey(), word);
        syncVerboseBtn();
      } else {
        say = `Steps are ${isVerbose() ? "on" : "off"}. Type /verbose on or /verbose off to change it.`;
      }
      messages.push({ msg_id: `cmd-${Date.now()}`, role: "agent", text: say, at: new Date().toISOString() });
      draw();
      return;
    }
    const typed = `/${cmd.name}${cmd.arg ? ` ${cmd.arg}` : ""}`;
    if ((cmd.name === "steer" || cmd.name === "btw") && !cmd.arg) {
      input.value = "";
      resizeInput();
      messages.push({ msg_id: `cmd-${Date.now()}`, role: "agent", text: cmd.name === "steer" ? "Type /steer and then what to add to the running work, for example: /steer use the blue one." : "Type /btw and then your question, for example: /btw what does the report so far say?", at: new Date().toISOString() });
      draw();
      return;
    }
    const side = cmd.name === "btw";
    const ownerId = `local-cmd-${Date.now()}`;
    // /steer shows only its own "steering: <text>" line; /stop and /btw show what the owner typed first
    if (cmd.name !== "steer") messages.push({ msg_id: ownerId, role: "owner", text: typed, ...(side ? { side: true } : {}), at: new Date().toISOString() });
    input.value = "";
    resizeInput();
    draw();
    const payload = { screen, command: cmd.name, text: cmd.arg };
    if (missionId) payload.mission_id = missionId;
    if (customSessionId) payload.session_id = customSessionId;
    const gen = chatGeneration;
    try {
      const res = await doFetch(`${base}/assist/command`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        errorLine.textContent = errBody?.error?.message ?? `HTTP ${res.status}`;
        setStatus("error");
        draw();
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (gen !== chatGeneration) return; // New chat was pressed meanwhile
      if (data?.msg_id) {
        const o = messages.find((m) => m.msg_id === ownerId);
        if (o) o.msg_id = `${data.msg_id}o`;
      }
      const id = data?.msg_id ?? `cmd-${Date.now()}`;
      if (!messages.some((m) => m.msg_id === id)) {
        messages.push({ msg_id: id, role: "agent", text: data?.say ?? "", ...(data?.side ? { side: true } : {}), at: new Date().toISOString() });
      }
      setStatus("ok");
      schedulePoll();
    } catch (err) {
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
    }
    draw();
  }

  async function submitPrompt(overrideText, { spoken = false, to = null } = {}) {
    const text = typeof overrideText === "string" ? overrideText.trim() : (input.value?.trim?.() ?? "");
    // R123: /new /stop /steer /btw are their own requests: they never wait behind the running turn (`sending`)
    const chatCmd = !spoken && doFetch ? parseChatCommand(text) : null;
    if (chatCmd) return runChatCmd(chatCmd);
    // R181 review fix (t_92c8d907 #1): while only answers to earlier questions run, the next question is sent at once (the server
    // queues it in order); before, Send and Enter did nothing until the answer came, so "a few questions in a row" never left the box
    if (!text || !doFetch) return;
    if (sending && assistInflight === 0) return;
    const gen = chatGeneration;
    if (!spoken) closeMentions();

    pendingSpokenReply = Boolean(spoken);
    sending = true;
    const machineByHandle = (h) => assistTargets.find((t) => t.kind === "machine" && (t.node === h || t.name === h || t.name === `${h} agent` || handleOf(targetLabel(t)) === h.toLowerCase()));
    if (text.startsWith("@") && missionId && !machineByHandle(/^@([^\s@]*)/.exec(text)?.[1] ?? "")) {
      const target = await agentTarget(text);
      if (target) return sendToAgent(text, target, spoken);
    }
    // "@effibit01 text" reaches that machine's own agent; the picker's choice does the same for every message
    let toAssist = to?.to ? to : talkTo?.assist ? talkTo : null;
    let sendText = text;
    const at = /^@([^\s@]+)\s+([\s\S]+)$/.exec(text);
    if (at) {
      const hit = machineByHandle(at[1]);
      if (hit) {
        toAssist = hit;
        sendText = at[2].trim();
      }
    }
    if (!toAssist && talkTo && !talkTo.assist && (missionId || minionAgents)) return sendToTask(text, false, spoken);

    waiting = true;
    emitAgentBusy(true);
    errorLine.textContent = "";
    // R181: the server answers one question per agent at a time; a question to an agent that still answers one of ours waits its turn
    const qKey = toAssist?.to ?? "";
    const queued = inflightOwners.some((o) => o.key === qKey);
    const ownerMsg = { msg_id: `local-${Date.now()}`, role: "owner", text, ...(spoken ? { spoken: true } : {}), ...(queued ? { queued: true } : {}), at: new Date().toISOString() };
    messages.push(ownerMsg);
    inflightOwners.push({ msg: ownerMsg, key: qKey });
    assistInflight += 1;
    // the box is free for the next question at once (an answer must never wipe what the owner is typing meanwhile)
    const typedHere = !spoken && typeof overrideText !== "string";
    if (typedHere) {
      input.value = "";
      resizeInput();
    }
    /** This question's POST ended: the next question to the same agent starts now (it sits under this answer). */
    let settled = false;
    const settle = () => {
      const t = Date.now();
      const endedAt = new Date(t).toISOString(); // this answer's time; the next question's turn starts just after it
      if (settled || gen !== chatGeneration) return endedAt; // once only; New chat reset the list
      settled = true;
      const i = inflightOwners.findIndex((o) => o.msg === ownerMsg);
      if (i >= 0) inflightOwners.splice(i, 1);
      assistInflight = Math.max(0, assistInflight - 1);
      const next = inflightOwners.find((o) => o.key === qKey);
      if (next?.msg.queued) {
        next.msg.queued = false;
        next.msg.at = new Date(t + 1).toISOString();
      }
      waiting = assistInflight > 0;
      sending = assistInflight > 0;
      return endedAt;
    };
    /** A question that failed gives its words back to an empty box, so the owner can send them again. */
    const giveBack = () => {
      if (typedHere && !(input.value ?? "").trim()) {
        input.value = text;
        resizeInput();
      }
    };
    setStatus("wait");
    draw();
    schedulePoll();

    const payload = {
      screen,
      text: sendText,
      form: typeof opts.getForm === "function" ? opts.getForm() : undefined,
    };
    if (missionId) payload.mission_id = missionId;
    if (toAssist) payload.to = toAssist.to;
    if (customSessionId) payload.session_id = customSessionId;
    if (typeof opts.getCanvas === "function") {
      try {
        const canvas = opts.getCanvas();
        if (Array.isArray(canvas) && canvas.length) payload.canvas = canvas;
      } catch {}
    }

    try {
      const res = await doFetch(`${base}/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const errBody = await res.json().catch(() => null);
        const code = errBody?.error?.code;
        const msg = errBody?.error?.message ?? `HTTP ${res.status}`;
        settle();
        giveBack();
        pendingSpokenReply = false;
        emitAgentBusy(waiting || remoteWorking);
        if (talking) setVoiceUi(voiceMuted ? "muted" : "listening");
        setStatus("error");
        if (res.status === 409 && code === "E_CONFLICT") {
          // R181 review fix (#3): the line already drawn says it never reached the agent (never an unanswered question)
          ownerMsg.queued = false;
          ownerMsg.notSent = /already waiting/i.test(msg) ? "too many waiting" : "still answering";
        } else if (code === "E_UNAVAILABLE") {
          messages.push({
            msg_id: `err-${Date.now()}`,
            role: "agent",
            text: msg || "No model is set up yet.",
            unavailable: true,
            at: new Date().toISOString(),
          });
        } else {
          errorLine.textContent = msg;
        }
        draw();
        return;
      }

      const data = await res.json();
      const answeredAt = settle();
      const turnSteps = liveSteps;
      liveSteps = [];
      if (gen !== chatGeneration) { emitAgentBusy(remoteWorking); return; } // D101 review: New chat was pressed while this turn ran
      emitAgentBusy(waiting || remoteWorking);
      if (data && "tool" in data) emitToolStatus(data.tool);
      sampleTag.hidden = true;
      setStatus("ok");
      const replyId = data?.msg_id ?? `agent-${Date.now()}`;
      const replyText = data?.say ?? "";
      // a poll may have brought this reply in already (another screen's poll or ours)
      if (!messages.some((m) => m.msg_id === replyId) && !findAgentReplyForQuestion(messages, replyText, ownerMsg)) {
        insertAnswer(ownerMsg, {
          msg_id: replyId,
          role: "agent",
          ...(toAssist && (toAssist.label || toAssist.name) ? { agentName: targetLabel(toAssist) } : {}),
          ...(toAssist?.to ? { to: toAssist.to } : {}),
          text: replyText,
          patch: data?.patch ?? null,
          ...(Array.isArray(data?.steps) && data.steps.length > 0 ? { steps: data.steps } : turnSteps.length > 0 ? { steps: turnSteps } : {}),
          at: answeredAt,
        });
        if (replyText) {
          emitReply(replyText);
          if (talking && pendingSpokenReply) {
            pendingSpokenReply = false;
            speakReply(replyText);
          } else if (talking) {
            setVoiceUi(voiceMuted ? "muted" : "listening");
          }
        } else if (talking) {
          pendingSpokenReply = false;
          setVoiceUi(voiceMuted ? "muted" : "listening");
        }
      }
      draw();
    } catch (err) {
      settle();
      giveBack();
      pendingSpokenReply = false;
      emitAgentBusy(waiting || remoteWorking);
      if (talking) setVoiceUi(voiceMuted ? "muted" : "listening");
      setStatus("error");
      errorLine.textContent = err?.message ?? String(err);
      draw();
    }
  }

  input.addEventListener("input", () => {
    resizeInput();
    updateSlash();
    void updateMentions();
  });

  input.addEventListener("keydown", (ev) => {
    if (!slashList.hidden && slashItems.length > 0 && !ev.isComposing) {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault?.();
        slashIdx = (slashIdx + (ev.key === "ArrowDown" ? 1 : slashItems.length - 1)) % slashItems.length;
        drawSlash();
        return;
      }
      // Enter on a whole command ("/stop", "/new") runs it; on a part ("/s") it completes the pick
      if ((ev.key === "Enter" && !ev.shiftKey && !parseChatCommand(input.value ?? "")) || ev.key === "Tab") {
        ev.preventDefault?.();
        pickSlash(slashIdx);
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        closeSlash();
        return;
      }
    }
    if (!mentionList.hidden && mentionItems.length > 0 && !ev.isComposing) {
      if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
        ev.preventDefault?.();
        mentionIdx = (mentionIdx + (ev.key === "ArrowDown" ? 1 : mentionItems.length - 1)) % mentionItems.length;
        drawMentions();
        return;
      }
      if ((ev.key === "Enter" && !ev.shiftKey) || ev.key === "Tab") {
        ev.preventDefault?.();
        pickMention(mentionIdx);
        return;
      }
      if (ev.key === "Escape") {
        ev.preventDefault?.();
        closeMentions();
        return;
      }
    }
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault?.();
      void submitPrompt();
    }
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void submitPrompt();
  });

  // R163: a fresh chat id made here, used when the node could not save New chat (it is sent with every message and history read)
  function localChatSessionId() {
    const rand = typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID().slice(0, 8) : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    return `assist-${screen || "mission"}${missionId ? `-${missionId}` : ""}-${rand}`;
  }

  async function newChat() {
    chatGeneration += 1; // D101 review: a reply still on its way from before New chat is dropped
    liveSteps = []; // R124: the old chat's step lines go too
    let nextMessages = [];
    if (doFetch) {
      // R163: whatever goes wrong on the node (on Windows the sessions file could not be saved: EPERM), the owner still gets an empty
      // chat now: a new session id made here is used for every message and every history read, and the raw error is not shown.
      const startLocally = () => {
        customSessionId = localChatSessionId();
        seenChatSession = customSessionId;
        nextMessages = [{
          msg_id: `new-${Date.now()}`,
          role: "agent",
          text: "New chat started - earlier messages are forgotten. I could not save it on the node just now; if this page reloads, press New chat again.",
          at: new Date().toISOString(),
        }];
      };
      try {
        const res = await doFetch(`${base}/assist/new`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ screen, ...(missionId ? { mission_id: missionId } : {}) }),
        });
        if (res.status === 404 || res.status === 405) {
          newChatBtn.hidden = true;
          newChatBtn.disabled = true;
          errorLine.textContent = "New chat is not supported on this page.";
          return currentSessionId();
        }
        if (!res.ok) {
          startLocally();
        } else {
          const data = await res.json().catch(() => null);
          if (typeof data?.session_id === "string" && data.session_id) {
            customSessionId = data.session_id;
            seenChatSession = data.session_id; // D101: our own New chat is not a change another window made
          } else {
            customSessionId = localChatSessionId(); // an answer without an id: still never fall back to the old session
            seenChatSession = customSessionId;
          }
          if (data?.message && typeof data.message.text === "string") {
            nextMessages = [data.message];
          } else if (typeof data?.agent === "string" || typeof data?.model === "string") {
            const agent = data.agent || "Kheira";
            const where = data.machine ? ` on ${data.machine}` : "";
            const what = data.model ? `model ${data.model}` : "model not set";
            nextMessages = [{
              msg_id: `new-${Date.now()}`,
              role: "agent",
              text: `New chat started - earlier messages are forgotten. Talking to ${agent}${where}, ${what}.`,
              at: new Date().toISOString(),
            }];
          }
        }
      } catch (err) {
        if (err?.name === "TypeError") { // the node did not answer at all: nothing changed there, keep the chat as it is
          errorLine.textContent = "I could not reach the node just now. Try New chat again in a moment.";
          setStatus("error");
          return currentSessionId();
        }
        startLocally();
      }
    }
    pickTalk(null); // R62: New chat is a drop point for the chosen agent
    for (const m of messages) if (m?.mission_line === true && String(m.at ?? "") > missionLineCut) missionLineCut = String(m.at);
    messages = nextMessages;
    hasLoadedOnce = false;
    waiting = false;
    sending = false;
    assistInflight = 0; // R181: the old chat's open questions no longer count (their answers are dropped by chatGeneration)
    inflightOwners.length = 0;
    errorLine.textContent = "";
    setStatus("ok");
    draw(true);
    return currentSessionId();
  }

  newChatBtn.addEventListener("click", (ev) => {
    ev.preventDefault?.();
    void newChat();
  });

  function setJudgement(view) {
    const waiting = view?.waiting_for_owner === true;
    pinBox.hidden = !waiting;
    if (!waiting) {
      pinBox.replaceChildren();
      return;
    }
    const open = node(doc, "button", "btn btn-small assist-pin-open", "Open goal check");
    open.type = "button";
    open.addEventListener("click", (ev) => {
      ev.preventDefault?.();
      opts.onOpenGoalCheck?.();
    });
    pinBox.replaceChildren(node(doc, "span", "assist-pin-text", "Waiting for you: check the goals and press Complete."), open);
  }

  /**
   * The chat of another mission (or, with "", the Overlord's: no mission): its history, step lines and approvals are read anew. The page calls
   * it when its selection changes (setMission); R193's Talk to calls it when the owner picks a mission or Overlord.
   */
  function openChat(nextId, name) {
    missionId = nextId || "";
    missionLabel = missionId ? String(name || talkList?.find((e) => e.kind === "mission" && e.mission_id === missionId)?.name || "").trim() : "";
    minionAgents = false;
    agentList = [];
    talkTo = null;
    customSessionId = null;
    hasLoadedOnce = false;
    input.placeholder = "Ask how to fill this in…";
    return Promise.all([refresh(), loadAgents(false)]).then(() => undefined);
  }

  const ready = Promise.all([refresh(), loadAgents(false), loadVoiceStatus()]).then(() => undefined);

  return {
    ready,
    setJudgement,
    refresh,
    newChat,
    getTalkTo: () => talkTo?.to ?? null,
    getSessionId: currentSessionId,
    setMission(nextId) {
      return openChat(nextId, "");
    },
    setScreen(nextScreen) {
      screen = nextScreen || "mission";
      customSessionId = null;
      hasLoadedOnce = false;
      return refresh();
    },
    close() {
      closed = true;
      stopTalking();
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (!opts.feed) doc?.removeEventListener?.("visibilitychange", onVisibility);
      unsubPoll?.();
      unsubPoll = null;
    },
  };
}
