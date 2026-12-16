// Shared Agent Chat assistant panel for mission-setup, team, and operate pages.
// Specification references:
// - specs/015-ui-flow/spec.md design decision 4 (overlord-assist no-tools session), scenario 2
// - specs/015-ui-flow/tasks.md 'HTTP shapes' (GET/POST /mission/api/assist) and 'Assist patches'
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

import { createVoice, detectLang, pickBrowserVoice, splitSentences } from "./voice.mjs";
// The cards of the chat log and the "Talk to" pull-down each live in their own module
import { approvalIsOpen, approvalNote, createChatCards, drawReply, orderRowMessages } from "./chat-cards.mjs";
import { createTalkTo, friendly, handleOf, targetLabel } from "./talk-to.mjs";
import { ensureCss, node } from "./page-kit.mjs";
import { formatAssistStatus } from "./assist-status.mjs";

export { approvalIsOpen, approvalNote };

const API_BASE = "/mission/api";

function micIcon(doc) {
  const mk = (tag) => (typeof doc.createElementNS === "function" ? doc.createElementNS("http://www.w3.org/2000/svg", tag) : doc.createElement(tag));
  const svg = mk("svg");
  for (const [k, v] of [["width", "16"], ["height", "16"], ["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "2"], ["stroke-linecap", "round"], ["aria-hidden", "true"]]) {
    svg.setAttribute(k, v);
  }
  const rect = mk("rect");
  for (const [k, v] of [["x", "9"], ["y", "3"], ["width", "6"], ["height", "12"], ["rx", "3"]]) rect.setAttribute(k, v);
  const path = mk("path");
  path.setAttribute("d", "M5 11a7 7 0 0 0 14 0M12 18v3");
  svg.append(rect, path);
  return svg;
}

export function listboxKeys(list, ev, { onPick, onClose, allowEnter = true } = {}) {
  if (!list || list.len <= 0 || ev?.isComposing) return false;
  if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
    ev.preventDefault?.();
    list.idx = (list.idx + (ev.key === "ArrowDown" ? 1 : list.len - 1)) % list.len;
    list.draw();
    return true;
  }
  if ((ev.key === "Enter" && !ev.shiftKey && allowEnter) || ev.key === "Tab") {
    ev.preventDefault?.();
    onPick(list.idx);
    return true;
  }
  if (ev.key === "Escape") {
    ev.preventDefault?.();
    onClose();
    return true;
  }
  return false;
}

export function resolveRecipient(text, talk, { to = null, missionId = "", allowAgent = true } = {}) {
  const targets = talk?.targets ?? [];
  const machineByHandle = (h) => targets.find((t) => t.kind === "machine" && (t.node === h || t.name === h || t.name === `${h} agent` || handleOf(targetLabel(t)) === h.toLowerCase()));
  const chatCmd = parseChatCommand(text);
  if (chatCmd) return { kind: "command", command: chatCmd, to: null, text };
  if (allowAgent && text.startsWith("@") && missionId && !machineByHandle(/^@([^\s@]*)/.exec(text)?.[1] ?? "")) {
    return { kind: "agent", to: null, text };
  }
  const toAssist = to?.to ? to : talk?.current?.assist ? talk.current : null;
  const at = /^@([^\s@]+)\s+([\s\S]+)$/.exec(text);
  if (at) {
    const hit = machineByHandle(at[1]);
    if (hit) {
      return { kind: "machine", to: hit, text: at[2].trim() };
    }
  }
  if (!toAssist && talk?.current && !talk.current.assist && (missionId || talk.minionAgents)) {
    return { kind: "task", to: talk.current, text };
  }
  return { kind: "assist", to: toAssist, text };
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

const MINION_TTL_MS = 10000;
const HINT_PHRASES = ["new mission", "open notepad on effibit01", "show the plan", "stop"];

// Chat commands. Typed at the very start of a message; an unknown /word is sent as normal text.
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

/** How long an approval may be open before the panel slows its poll (1 minute), and the slowest it then polls (every 5 s). */
const APPROVAL_SLOW_AFTER_MS = 60_000;
const APPROVAL_SLOW_POLL_MS = 5000;
/** Poll GET /mission/api/assist/partial every 250 ms while a turn runs so the reply shows as it is written. */
const PARTIAL_POLL_MS = 250;

function buildAssistUrl(base, screen, missionId, sessionId) {
  const qs = new URLSearchParams();
  qs.set("screen", screen || "mission");
  if (missionId) qs.set("mission_id", missionId);
  // After New chat every history read names the new session, so an old session's messages never come back
  if (sessionId) qs.set("session_id", sessionId);
  return `${base}/assist?${qs.toString()}`;
}

function buildPartialUrl(base, screen, missionId, sessionId, since) {
  const qs = new URLSearchParams();
  qs.set("screen", screen || "mission");
  if (missionId) qs.set("mission_id", missionId);
  if (sessionId) qs.set("session_id", sessionId);
  qs.set("since", String(since > 0 ? since : 0));
  return `${base}/assist/partial?${qs.toString()}`;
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
  ensureCss(doc, "voice.css", "data-trellis-voice-css");
  ensureCss(doc, "chat.css", "data-trellis-chat-css");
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
  // The owner may send while an answer runs; the server queues the message (turn_queue.ts) and
  // answers it after the ones before it. These are the questions sent here whose POST is still open, oldest first, with the agent
  // they went to (`key`: the server keeps one queue per agent, so only a question to the same agent waits).
  let assistInflight = 0;
  const inflightOwners = [];
  let hasLoadedOnce = false;
  let userScrolledUp = false;
  let lastMsgSignature = "";
  let messages = [];
  const pollMs = typeof opts.pollMs === "number" ? opts.pollMs : 1500;
  const partialPollMs = typeof opts.partialPollMs === "number" ? opts.partialPollMs : (pollMs === 0 ? 0 : PARTIAL_POLL_MS);
  const idlePollMs = typeof opts.idlePollMs === "number" && opts.idlePollMs > 0 ? opts.idlePollMs : 0;
  // While the mission's own lines keep arriving (the server says `live`) the panel asks every few seconds, not every idlePollMs
  const livePollMs = typeof opts.livePollMs === "number" && opts.livePollMs > 0 ? opts.livePollMs : 3000;
  const LIVE_HOLD_MS = 150_000;
  let missionLive = false;
  let liveUntil = 0;
  // New chat hides the mission lines shown so far (when this window's own New chat id was never saved on the node, its history cannot say where the chat began)
  let missionLineCut = "";
  const missionLineHidden = (m) => m?.mission_line === true && missionLineCut !== "" && String(m.at ?? "") <= missionLineCut;
  const nowMs = opts.now ?? (() => Date.now());
  const agentsPollMs = typeof opts.agentsPollMs === "number" ? opts.agentsPollMs : (opts.feed ? 30_000 : 0);
  let unsubPoll = null;
  let pollTimer = null;
  let pollInFlight = false;
  let lastNoteSig = "";
  let closed = false;
  // Another screen's agent turn is running (the server says so with the history)
  let remoteWorking = false;
  // Live partial reply while the helper writes its answer (250 ms poll of GET /assist/partial)
  let partialText = "";
  let partialSeq = 0;
  let partialTimer = null;
  let partialInFlightEpoch = 0;
  let partialEpoch = 0;
  let partialStopped = false;
  let partialUnsupported = false;
  // The node's chat session as the last poll or New chat told us. When it changes under us (New chat pressed in another
  // window or in the browser add-on) this window starts empty too; a node that names none (the overlord) never clears anything.
  let seenChatSession = null;
  // Verbose. One short line per step the agent takes, under "Thinking…", then folded into one "N steps" line.
  // On by default; the choice is remembered per chat (this screen and mission) in the browser.
  let liveSteps = [];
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
    draw();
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
  header.append(titleWrap, sampleTag);

  // "Talk to" picker: the chat helper (default) or a task agent of the selected mission.
  const talkRow = node(doc, "div", "assist-talk at-talk");
  talkRow.setAttribute("aria-label", "Talk to");
  talkRow.hidden = true;
  const talkHint = node(doc, "p", "assist-talk-hint");
  talkHint.hidden = true;
  // talk-to.mjs builds the pull-down; the panel puts it in its row, under its label
  const field = (label, control) => {
    const f = node(doc, "label", "at-field");
    f.append(node(doc, "span", "at-field-label", label), control);
    return f;
  };
  const showSelect = (sel) => talkRow.replaceChildren(field("Talk to", sel));
  let offerResume = null; // { text, agent } after a not-running refusal
  const resumeRow = node(doc, "div", "assist-resume");
  resumeRow.hidden = true;

  // An open judgement waits at the top of the chat (outside the scrolling log) while the mission waits for the owner.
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
  const statusLine = node(doc, "div", "assist-status");
  statusLine.hidden = true;

  const suggestionsRow = node(doc, "div", "assist-suggestions");
  suggestionsRow.hidden = true;

  const errorLine = node(doc, "p", "assist-error");
  errorLine.setAttribute("aria-live", "polite");

  const form = node(doc, "form", "assist-form");
  const input = node(doc, "textarea", "assist-input");
  input.rows = 3;
  input.setAttribute("rows", "3");
  input.placeholder = "Ask how to fill this in…";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("aria-label", "Ask agent");
  input.setAttribute("aria-haspopup", "listbox");
  input.setAttribute("aria-expanded", "false");
  input.value = "";

  const sendBtn = node(doc, "button", "btn assist-send", "Send");
  sendBtn.setAttribute("title", "Send message (Enter)");
  sendBtn.type = "submit";
  sendBtn.disabled = true; // nothing to send yet
  // While the agent works and the box is empty, Stop takes Send's place; with text in the box Send queues it
  const stopBtn = node(doc, "button", "btn assist-send assist-stop-btn", "Stop");
  stopBtn.type = "button";
  stopBtn.hidden = true;
  stopBtn.addEventListener("click", () => void runChatCmd({ name: "stop", arg: "" }));
  const stepsChip = node(doc, "button", "btn assist-steps-chip");
  stepsChip.type = "button";
  stepsChip.setAttribute("title", "Show or hide what the agent is doing, step by step");
  stepsChip.addEventListener("click", () => setVerbose(!isVerbose()));
  const talkBtn = node(doc, "button", "btn voice-btn assist-voice-talk");
  talkBtn.type = "button";
  talkBtn.append(micIcon(doc));
  talkBtn.setAttribute("aria-pressed", "false");
  talkBtn.setAttribute("aria-label", "Talk");
  talkBtn.setAttribute("title", "Talk");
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
  // Typing "/" lists the four commands with one plain line each
  const slashList = node(doc, "ul", "assist-mention-list assist-slash-list");
  slashList.setAttribute("role", "listbox");
  slashList.setAttribute("aria-label", "Chat commands");
  slashList.hidden = true;
  const inputBox = node(doc, "div", "assist-input-box");
  inputBox.append(input, talkBtn);
  form.append(mentionList, slashList, inputBox, stepsChip, sendBtn, stopBtn);

  el.replaceChildren(header, talkRow, talkHint, pinBox, log, newMsgChip, statusLine, suggestionsRow, errorLine, resumeRow, voiceRow, form, mentionHint);
  el.dataset.assistMounted = "1";
  drawMentionHint();

  const talk = createTalkTo({
    doc,
    doFetch,
    base,
    nowMs,
    row: talkRow,
    hint: talkHint,
    showSelect,
    screen: () => screen,
    missionId: () => missionId,
    missionName: opts.mission?.name,
    openChat,
    redraw: draw,
    onPick(agent) {
      offerResume = null;
      resumeRow.hidden = true;
      errorLine.textContent = "";
      input.placeholder = agent?.assist ? `Message ${targetLabel(agent)}…` : agent ? `Tell ${friendly(agent.name)} what to do…` : "Ask how to fill this in…";
    },
    onDrawn: drawMentionHint,
    onPicked: pollApprovals,
  });
  const cards = createChatCards({
    doc,
    talk,
    doFetch,
    base,
    nowMs,
    errorLine,
    isVerbose,
    isSending: () => sending,
    redraw: draw,
    redo: (to) => void submitPrompt("redo", { to }),
    applyPatch: (patch) => opts.applyPatch?.(patch),
    holdLive,
    pollApprovals,
  });

  // Send is off while the input is empty or a send is in flight; the Steps chip and Stop follow the same redraws
  function updateSend() {
    const on = isVerbose();
    stepsChip.textContent = on ? "Steps: on" : "Steps: off";
    stepsChip.setAttribute("aria-pressed", String(on));
    stopBtn.hidden = !((waiting || remoteWorking) && !(input.value ?? "").trim());
    sendBtn.hidden = !stopBtn.hidden;
    // A command is never held back by the running turn
    // Nor is a question while only answers run here (the server queues it), so the owner can ask a few in a row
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

  function clearPartialTimer() {
    if (partialTimer !== null) {
      clearTimeout(partialTimer);
      partialTimer = null;
    }
  }

  function resetPartial({ stopped = false } = {}) {
    partialEpoch += 1;
    partialText = "";
    partialSeq = 0;
    partialStopped = stopped;
    clearPartialTimer();
  }

  function shouldPollPartial() {
    return !closed && partialPollMs > 0 && !partialUnsupported && Boolean(doFetch) && !partialStopped && (waiting || remoteWorking) && (!talk.current || Boolean(talk.current.assist));
  }

  /**
   * Tells the page (floating.mjs) how many approvals in this chat wait for the owner, once per change, so the floating
   * panel turns solid. Only an event: nothing here ever moves the keyboard focus (the owner may be typing in the app).
   */
  function openApprovals() {
    const now = nowMs();
    return messages.filter((m) => m?.role === "agent" && m.approval && typeof m.approval === "object" && approvalIsOpen(m.approval, now));
  }

  let lastNeedsYou = 0;
  function announceNeedsYou() {
    const open = openApprovals();
    if (open.length === lastNeedsYou) return;
    lastNeedsYou = open.length;
    if (typeof doc?.dispatchEvent !== "function" || typeof CustomEvent !== "function") return;
    const first = String(open[0]?.text ?? "").split("\n")[0].trim().slice(0, 60);
    doc.dispatchEvent(new CustomEvent("kheira:chat-needs-you", { detail: { count: open.length, text: first } }));
  }

  let workStartedAt = null;
  let statusTimer = null;
  function stopStatusTimer() {
    if (statusTimer !== null) {
      clearInterval(statusTimer);
      statusTimer = null;
    }
  }
  function updateStatusLine() {
    const busy = waiting || remoteWorking;
    if (busy) {
      if (workStartedAt === null) workStartedAt = nowMs();
      if (statusTimer === null && !closed) {
        statusTimer = setInterval(updateStatusLine, 1000);
        statusTimer?.unref?.();
      }
    } else {
      workStartedAt = null;
      stopStatusTimer();
    }
    const text = formatAssistStatus({
      steps: liveSteps,
      working: busy,
      approvals: openApprovals(),
      now: nowMs(),
      startedAt: workStartedAt,
    });
    statusLine.textContent = text;
    statusLine.hidden = !text;
  }

  function draw(forceScroll = false) {
    const wasAtBottom = !userScrolledUp && isNearBottom();
    const shownPartial = (waiting || remoteWorking) && !partialStopped && partialText ? talk.friendlyText(partialText) : "";
    const sig = `${messages.length}:${messages[messages.length - 1]?.msg_id ?? ""}:${waiting ? 1 : 0}:${remoteWorking ? 1 : 0}:${liveSteps.length}:${shownPartial}`;
    const hasNew = sig !== lastMsgSignature;
    lastMsgSignature = sig;

    const nodes = cards.render(messages, { working: waiting || remoteWorking, liveSteps });
    if (shownPartial) {
      const bubble = node(doc, "div", "assist-msg assist-msg-agent assist-msg-partial");
      bubble.append(drawReply(node(doc, "p", "assist-msg-text assist-partial-text"), shownPartial));
      const idx = nodes.findIndex((n) => n?.classList?.contains?.("assist-thinking"));
      if (idx >= 0) nodes.splice(idx + 1, 0, bubble);
      else nodes.push(bubble);
    }
    const banner = talk.banner();
    if (banner) nodes.push(banner);
    log.replaceChildren(...nodes);
    announceNeedsYou();
    updateStatusLine();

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

  // ---- Voice (browser Silero VAD + SenseVoice STT, browser speechSynthesis TTS) ----
  let talking = false;
  let voiceReady = false;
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

  function idleVoiceState() {
    return !voiceReady ? "starting" : (voiceMuted ? "muted" : "listening");
  }

  function setVoiceUi(nextState, reason) {
    const labels = {
      starting: "Starting voice...",
      listening: "Listening",
      "hearing you": "Hearing you",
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
      if (talking) setVoiceUi(idleVoiceState());
      return;
    }
    const replyLang = detectLang(text);
    const voices = synth && typeof synth.getVoices === "function" ? synth.getVoices() : [];
    const chosenVoice = pickBrowserVoice(voices, replyLang);
    if (!synth || typeof synth.speak !== "function" || !UtteranceCtor || !chosenVoice) {
      if (!warnedNoVoiceLangs.has(replyLang)) {
        warnedNoVoiceLangs.add(replyLang);
        const langLabel = replyLang === "zh" ? "Chinese" : "English";
        setVoiceUi("error", `No browser voice for ${langLabel} — showing text only`);
      } else if (talking) {
        setVoiceUi(idleVoiceState());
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
          setVoiceUi(idleVoiceState());
        }
      };
      u.onend = done;
      u.onerror = done;
      synth.speak(u);
    }
  }

  function syncTalkBtn(active) {
    const label = active ? "Stop talking" : "Talk";
    talkBtn.setAttribute("aria-pressed", active ? "true" : "false");
    talkBtn.setAttribute("aria-label", label);
    talkBtn.setAttribute("title", label);
  }

  function stopTalking() {
    talking = false;
    voiceReady = false;
    voiceMuted = false;
    pendingSpokenReply = false;
    cancelSpeech();
    syncTalkBtn(false);
    muteBtn.textContent = "Mute mic";
    muteBtn.setAttribute("aria-pressed", "false");
    try { voiceCtrl?.stop?.(); } catch {}
    setVoiceUi("off");
  }

  async function startTalking() {
    if (talking || closed) return;
    talking = true;
    voiceReady = false;
    voiceMuted = false;
    syncTalkBtn(true);
    muteBtn.textContent = "Mute mic";
    muteBtn.setAttribute("aria-pressed", "false");
    setVoiceUi("starting");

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
            voiceReady = false;
            voiceMuted = false;
            pendingSpokenReply = false;
            cancelSpeech();
            syncTalkBtn(false);
            setVoiceUi("error", reason);
            return;
          }
          if (!talking) return;
          if (nextState === "off") {
            stopTalking();
            return;
          }
          if (nextState !== "starting") voiceReady = true;
          if (speakingCount > 0 && (nextState === "listening" || nextState === "muted")) return;
          setVoiceUi(nextState, reason);
        },
        onError: (err) => {
          if (talking && !closed && err?.message) setVoiceUi("error", err.message);
        },
        onTranscript: (text) => {
          if (!talking || closed) return;
          const raw = String(text ?? "").trim();
          if (!raw) {
            setVoiceUi(idleVoiceState());
            return;
          }
          const filtered = applyBeforeSend(raw);
          const finalText = String(filtered ?? "").trim();
          if (!finalText) {
            setVoiceUi(idleVoiceState());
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

  function setTalkUnavailable(reason) {
    const why = String(reason || "Voice is not available");
    talkBtn.hidden = true;
    talkBtn.setAttribute("aria-label", why);
    talkBtn.setAttribute("title", why);
  }

  let prefetchedVoiceAssets = false;
  function prefetchVoiceAssets() {
    if (prefetchedVoiceAssets || !doFetch) return;
    prefetchedVoiceAssets = true;
    for (const file of ["bundle.min.js", "silero_vad_v5.onnx", "ort-wasm-simd-threaded.wasm"]) {
      try {
        Promise.resolve(doFetch(`${base}/voice/assets/${file}`)).catch(() => {});
      } catch {}
    }
  }

  async function loadVoiceStatus() {
    if (!doFetch) return setTalkUnavailable();
    try {
      const res = await doFetch(`${base}/voice/status`, { headers: { Accept: "application/json" } });
      if (!res.ok) return setTalkUnavailable();
      const data = await res.json().catch(() => null);
      if (data?.available) {
        talkBtn.hidden = false;
        syncTalkBtn(talking);
        prefetchVoiceAssets();
      } else {
        setTalkUnavailable(data?.reason);
      }
    } catch {
      setTalkUnavailable();
    }
  }

  /** By time; a question still waiting for its turn stays below everything that is already answered or running. */
  function sortMessages() {
    messages.sort((x, y) => (x?.queued ? 1 : 0) - (y?.queued ? 1 : 0) || String(x.at ?? "").localeCompare(String(y.at ?? "")));
  }

  /** An answer goes right under its own question (before the next question), even when later questions were sent meanwhile. */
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
   * Returns the existing agent message for the same question turn if one already has `text`.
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
          resetPartial();
          cleared = true;
        }
        seenChatSession = chatSession;
      }
      missionLive = data?.live === true;
      const fresh = Array.isArray(data?.messages) ? data.messages.filter((m) => m?.approval) : [];
      const chatData = screen === "operate" && missionId ? await fetchMissionChat() : undefined;
      for (const m of orderRowMessages(chatData ?? null, fresh, messages)) fresh.push(m);
      let changed = cleared;
      const rw = data?.working === true && !waiting;
      if (rw !== remoteWorking) {
        remoteWorking = rw;
        if (rw) {
          partialStopped = false;
          schedulePartialPoll();
        } else if (!waiting) {
          resetPartial();
        }
        changed = true;
      }
      // The live step lines come on this same poll (the server sends them only while the agent works)
      const nextSteps = Array.isArray(data?.steps) ? data.steps : [];
      if (nextSteps.length !== liveSteps.length || nextSteps[nextSteps.length - 1]?.text !== liveSteps[liveSteps.length - 1]?.text) {
        liveSteps = nextSteps;
        changed = true;
      }
      emitAgentBusy(waiting || remoteWorking);
      if (data && "tool" in data) emitToolStatus(data.tool);
      // Lines another screen (or the agent) added show here without a reload; ours keep their place
      const rest = Array.isArray(data?.messages) ? data.messages.filter((m) => m?.msg_id && !m.approval) : [];
      let lastOwner = null;
      for (const m of rest) {
        if (missionLineHidden(m)) continue;
        if (m.role === "owner") lastOwner = m;
        const known = messages.find((x) => x.msg_id === m.msg_id);
        if (known) {
          // The steps of a finished answer arrive with the history; the line folds as soon as they do
          if (Array.isArray(m.steps) && m.steps.length > 0 && !(known.steps?.length >= m.steps.length)) {
            known.steps = m.steps;
            changed = true;
          }
          continue;
        }
        const mine = m.role === "owner" ? messages.find((x) => String(x.msg_id).startsWith("local-") && x.text === m.text) : null;
        if (mine) {
          mine.msg_id = m.msg_id;
          // A message that waited for its turn takes the time its turn started, so it sits under the answer before it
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
          // A mission line is shown, never read aloud or counted as the helper's reply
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
      // The countdown under an open approval changes by itself; redraw when its words (or the end of it) change
      const noteSig = messages.filter((m) => m?.approval).map((m) => approvalNote(m.approval, nowMs())).join("|");
      if (noteSig !== lastNoteSig) {
        lastNoteSig = noteSig;
        changed = true;
      }
      if (changed) draw();
    } catch {
      // the next poll tries again
    }
    if (nowMs() - talk.loadedAt >= agentsPollMs) void talk.load(true);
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

  /** Something was just approved or started again: poll at the live pace for a while, even before the server says `live`. */
  function holdLive() {
    liveUntil = Math.max(liveUntil, nowMs() + LIVE_HOLD_MS);
  }

  function currentPollIntervalMs() {
    if (closed || !pollMs || !doFetch) return 0;
    const now = nowMs();
    // An approval that ended (answered, ran out of time, stopped) keeps nothing polling fast
    const open = messages.filter((m) => approvalIsOpen(m?.approval, now));
    const pending = open.length > 0;
    // After a plan approval or Start succeeds, keep polling at livePollMs for 150 s even if server live is false
    const live = missionLive || liveUntil > now;
    if (!waiting && !remoteWorking && !pending && !talk.current && !idlePollMs && !live) return 0;
    const ms = waiting || remoteWorking || pending || talk.current ? pollMs : live ? Math.min(livePollMs, idlePollMs || livePollMs) : idlePollMs;
    // With an approval open longer than 1 minute the panel asks at most every 5 s
    const longOpen = open.some((m) => now - Date.parse(m.at) > APPROVAL_SLOW_AFTER_MS);
    return longOpen ? Math.max(ms, APPROVAL_SLOW_POLL_MS) : ms;
  }

  const onVisibility = () => {
    if (!closed && doc?.visibilityState !== "hidden") {
      if (currentPollIntervalMs() > 0) void pollApprovals();
      if (shouldPollPartial()) schedulePartialPoll();
    }
  };
  if (!opts.feed && doc?.addEventListener) {
    doc.addEventListener("visibilitychange", onVisibility);
  }

  async function pollPartial() {
    if (!shouldPollPartial() || partialInFlightEpoch === partialEpoch || doc?.visibilityState === "hidden") return;
    const epoch = partialEpoch;
    partialInFlightEpoch = epoch;
    try {
      const res = await doFetch(buildPartialUrl(base, screen, missionId, customSessionId, partialSeq), {
        headers: { Accept: "application/json" },
      });
      if (epoch !== partialEpoch || !shouldPollPartial()) return;
      if (!res.ok) {
        if (res.status === 404 || res.status === 405) partialUnsupported = true;
        return;
      }
      const data = await res.json().catch(() => null);
      if (epoch !== partialEpoch || !shouldPollPartial() || !data) return;
      if (data.active === false) {
        if (partialText !== "" || partialSeq !== 0) {
          partialText = "";
          partialSeq = 0;
          draw();
        }
        return;
      }
      if (typeof data.seq === "number" && data.seq > partialSeq) {
        partialSeq = data.seq;
      }
      if (typeof data.say === "string" && data.say !== partialText) {
        partialText = data.say;
        draw();
      }
    } catch {
      // the next poll tries again
    } finally {
      if (partialInFlightEpoch === epoch) partialInFlightEpoch = 0;
      if (epoch === partialEpoch && shouldPollPartial()) schedulePartialPoll();
    }
  }

  function schedulePartialPoll() {
    if (!shouldPollPartial() || doc?.visibilityState === "hidden") return;
    if (partialTimer !== null || partialInFlightEpoch === partialEpoch) return;
    const epoch = partialEpoch;
    partialTimer = setTimeout(() => {
      partialTimer = null;
      if (epoch !== partialEpoch) return;
      void pollPartial();
    }, partialPollMs);
    partialTimer?.unref?.();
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

  function drawMentionHint() {
    const parts = HINT_PHRASES.flatMap((phrase, i) => (
      i
        ? [node(doc, "span", "at-sep", " · "), node(doc, "span", "assist-hint-phrase", phrase)]
        : [node(doc, "span", "assist-hint-phrase", phrase)]
    ));
    mentionHint.replaceChildren(node(doc, "span", "", "Say: "), ...parts);
    mentionHint.hidden = false;
  }

  /** The chosen agent's replies and progress lines from the mission chat, shown under its name. Returns whether any is new. */
  async function pollAgent(prefetchedChat = undefined) {
    if (!talk.current || talk.current.assist || !doFetch) return false;
    if (!missionId) {
      // minion page: no thread of replies here, keep the agent's state fresh
      if (nowMs() - talk.loadedAt >= agentsPollMs) await talk.load(true);
      return false;
    }
    try {
      const data = prefetchedChat !== undefined ? prefetchedChat : await fetchMissionChat();
      const list = Array.isArray(data) ? data : [];
      let changed = false;
      for (const m of list) {
        if (!m?.msg_id || m.refs?.task_id !== talk.current.task_id || String(m.from ?? "").startsWith("human:") || !m.text) continue;
        const id = `agent:${m.msg_id}`;
        if (messages.some((x) => x.msg_id === id)) continue;
        messages.push({ msg_id: id, role: "agent", agentName: talk.current.name, text: m.text, at: m.at ?? "" });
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
    const agent = talk.current;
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
        if (resume) holdLive();
        messages.push({ msg_id: `sent-${Date.now()}`, role: "agent", agentName: agent.name, text: resume ? `started again and sent to ${agent.name}` : `sent to ${agent.name}`, at: new Date().toISOString() });
        void talk.load(true);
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
      if (typeof data?.session_id === "string" && data.session_id) seenChatSession = data.session_id;
      if (screen === "operate" && missionId) {
        messages.push(...orderRowMessages(await fetchMissionChat(), messages, messages));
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

  // "@" picks an agent: the board's minions, fetched once per open and cached for MINION_TTL_MS.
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
    if (!q || (!missionId && talk.targets.length === 0) || !doFetch) return closeMentions();
    const list = await loadMinions();
    const now = mentionQuery();
    if (!now) return closeMentions();
    // Machines by their friendly name first; a board minion that is one of them is not listed twice
    const machines = talk.targets.filter((t) => t.kind === "machine").map((t) => ({ minion: t.node, handle: handleOf(targetLabel(t)), label: targetLabel(t), raw: t.node, online: true, job: t.job || "idle" }));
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

  /** /new, /stop, /steer, /btw. Answered at once, whatever the agent is doing. */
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
      // A local setting, never sent to the agent
      input.value = "";
      resizeInput();
      const word = cmd.arg.toLowerCase();
      let say;
      if (word === "on" || word === "off") {
        say = word === "on" ? "Steps are on. You will see what I am doing while I work." : "Steps are off. You will only see my answers.";
        storeSet(verboseKey(), word);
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
    if (cmd.name === "stop") resetPartial({ stopped: true });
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
    let route = resolveRecipient(text, talk, { to, missionId });
    if (!spoken && doFetch && route.kind === "command") return runChatCmd(route.command);
    // While only answers to earlier questions run, the next question is sent at once (the server
    // queues it in order); before, Send and Enter did nothing until the answer came, so "a few questions in a row" never left the box
    if (!text || !doFetch) return;
    if (sending && assistInflight === 0) return;
    const gen = chatGeneration;
    if (!spoken) closeMentions();

    pendingSpokenReply = Boolean(spoken);
    sending = true;
    if (route.kind === "agent") {
      const target = await agentTarget(text);
      if (target) return sendToAgent(text, target, spoken);
      route = resolveRecipient(text, talk, { to, missionId, allowAgent: false });
    }
    if (route.kind === "task") return sendToTask(text, false, spoken);
    const toAssist = route.to;
    const sendText = route.text;

    waiting = true;
    emitAgentBusy(true);
    errorLine.textContent = "";
    // The server answers one question per agent at a time; a question to an agent that still answers one of ours waits its turn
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
      if (assistInflight === 0) resetPartial();
      else {
        partialEpoch += 1;
        partialText = "";
        partialSeq = 0;
        clearPartialTimer();
        schedulePartialPoll();
      }
      return endedAt;
    };
    /** A question that failed gives its words back to an empty box, so the owner can send them again. */
    const giveBack = () => {
      if (typedHere && !(input.value ?? "").trim()) {
        input.value = text;
        resizeInput();
      }
    };
    if (assistInflight === 1) resetPartial();
    else partialStopped = false;
    setStatus("wait");
    draw();
    schedulePoll();
    schedulePartialPoll();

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

    const fail = () => {
      settle();
      giveBack();
      pendingSpokenReply = false;
      emitAgentBusy(waiting || remoteWorking);
      if (talking) setVoiceUi(idleVoiceState());
      setStatus("error");
    };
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
        fail();
        if (res.status === 409 && code === "E_CONFLICT") {
          // The line already drawn says it never reached the agent (never an unanswered question)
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
      if (gen !== chatGeneration) { emitAgentBusy(remoteWorking); return; } // New chat was pressed while this turn ran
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
            setVoiceUi(idleVoiceState());
          }
        } else if (talking) {
          pendingSpokenReply = false;
          setVoiceUi(idleVoiceState());
        }
      }
      draw();
    } catch (err) {
      fail();
      errorLine.textContent = err?.message ?? String(err);
      draw();
    }
  }

  input.addEventListener("input", () => {
    resizeInput();
    updateSlash();
    void updateMentions();
  });

  const slashKeyList = { get len() { return slashList.hidden ? 0 : slashItems.length; }, get idx() { return slashIdx; }, set idx(v) { slashIdx = v; }, draw: drawSlash };
  const mentionKeyList = { get len() { return mentionList.hidden ? 0 : mentionItems.length; }, get idx() { return mentionIdx; }, set idx(v) { mentionIdx = v; }, draw: drawMentions };
  input.addEventListener("keydown", (ev) => {
    if (listboxKeys(slashKeyList, ev, { onPick: pickSlash, onClose: closeSlash, allowEnter: !parseChatCommand(input.value ?? "") })) return;
    if (listboxKeys(mentionKeyList, ev, { onPick: pickMention, onClose: closeMentions })) return;
    if (ev.key === "Enter" && !ev.shiftKey && !ev.isComposing) {
      ev.preventDefault?.();
      void submitPrompt();
    }
  });

  form.addEventListener("submit", (ev) => {
    ev.preventDefault();
    void submitPrompt();
  });

  // A fresh chat id made here, used when the node could not save New chat (it is sent with every message and history read)
  function localChatSessionId() {
    const rand = typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID().slice(0, 8) : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    return `assist-${screen || "mission"}${missionId ? `-${missionId}` : ""}-${rand}`;
  }

  async function newChat() {
    chatGeneration += 1; // a reply still on its way from before New chat is dropped
    liveSteps = []; // the old chat's step lines go too
    resetPartial();
    let nextMessages = [];
    if (doFetch) {
      // Whatever goes wrong on the node (on Windows the sessions file could not be saved: EPERM), the owner still gets an empty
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
          errorLine.textContent = "New chat is not supported on this page.";
          return currentSessionId();
        }
        if (!res.ok) {
          startLocally();
        } else {
          const data = await res.json().catch(() => null);
          if (typeof data?.session_id === "string" && data.session_id) {
            customSessionId = data.session_id;
            seenChatSession = data.session_id; // our own New chat is not a change another window made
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
    talk.pick(null); // New chat is a drop point for the chosen agent
    for (const m of messages) if (m?.mission_line === true && String(m.at ?? "") > missionLineCut) missionLineCut = String(m.at);
    messages = nextMessages;
    hasLoadedOnce = false;
    waiting = false;
    sending = false;
    assistInflight = 0; // the old chat's open questions no longer count (their answers are dropped by chatGeneration)
    inflightOwners.length = 0;
    resetPartial();
    errorLine.textContent = "";
    setStatus("ok");
    draw(true);
    return currentSessionId();
  }

  const onPageAction = (ev) => {
    const d = ev?.detail;
    if (!d || typeof d.page_action !== "string") return;
    if (d.page_action === "new_chat") {
      ev.preventDefault?.();
      d.said = "Started a new chat.";
      Promise.resolve().then(() => newChat());
    } else if (d.page_action === "steps") {
      ev.preventDefault?.();
      const on = d.args?.on === true;
      setVerbose(on);
      d.said = on ? "Steps are on. You see what the agent does while it works." : "Steps are off. You see only the answers.";
    }
  };
  if (doc?.addEventListener) doc.addEventListener("kheira:page-action", onPageAction);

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
   * it when its selection changes (setMission); Talk to calls it when the owner picks a mission or Overlord.
   */
  function openChat(nextId, name) {
    missionId = nextId || "";
    talk.reset(name);
    customSessionId = null;
    hasLoadedOnce = false;
    partialUnsupported = false;
    resetPartial();
    input.placeholder = "Ask how to fill this in…";
    return Promise.all([refresh(), talk.load(false)]).then(() => undefined);
  }

  const ready = Promise.all([refresh(), talk.load(false), loadVoiceStatus()]).then(() => undefined);

  return {
    ready,
    setJudgement,
    refresh,
    newChat,
    getTalkTo: () => talk.current?.to ?? null,
    getSessionId: currentSessionId,
    setMission(nextId) {
      return openChat(nextId, "");
    },
    setScreen(nextScreen) {
      screen = nextScreen || "mission";
      customSessionId = null;
      hasLoadedOnce = false;
      partialUnsupported = false;
      resetPartial();
      return refresh();
    },
    close() {
      closed = true;
      stopStatusTimer();
      stopTalking();
      resetPartial();
      if (pollTimer !== null) {
        clearTimeout(pollTimer);
        pollTimer = null;
      }
      if (!opts.feed) doc?.removeEventListener?.("visibilitychange", onVisibility);
      doc?.removeEventListener?.("kheira:page-action", onPageAction);
      unsubPoll?.();
      unsubPoll = null;
    },
  };
}
