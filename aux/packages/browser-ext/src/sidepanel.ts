// Side panel UI controller: sticky 42 px header with Chat | Learn switch, 28 px status row + drawer, Chat view, and Learn view.

import { type AttachedTabInfo, parseConnectInput } from "./protocol.ts";
import { createLearnView } from "./learn_view.ts";
import {
  type AssistChatMessage,
  type AssistMission,
  type ChatItem,
  type ChatStepLine,
  getVerbose,
  setVerbose,
  verboseAnswer,
  type PermissionsApiLike,
  applyApprovalDecision,
  approvalIsOpen,
  buildChatItems,
  createOpenQuestions,
  chatPollDelayMs,
  commandUsage,
  parseChatCommand,
  sendChatCommand,
  slashMatches,
  decideChatApproval,
  fetchAssistPartial,
  fetchAssistView,
  fetchLearnStatus,
  formatWatchLearnTimer,
  applyChatPoll,
  getAssistSessionId,
  isLearnCapReached,
  missionLabel,
  newestMissionLine,
  pollAssistMission,
  requestNodeHostPermission,
  resetAssistSessionId,
  startNewChatSession,
  sendAssistMessage,
  startWatchLearn,
  stopWatchLearn,
} from "./sidepanel_api.ts";
import { createSidepanelReviews } from "./sidepanel_review.ts";
import { formatAssistStatus } from "../../mission/static/assist-status.mjs";
import { drawReply } from "../../mission/static/chat-cards.mjs";
import { createTalk } from "../../mission/static/talk-control.mjs";
import { createPanelTalk } from "./sidepanel_talk.ts";
import { mountTextSize } from "./sidepanel_text_size.ts";

declare const chrome: {
  runtime: {
    getManifest?(): { version?: string };
    getURL(path: string): string;
    sendMessage(msg: unknown): Promise<{ ok: boolean; state?: BgState; error?: { code: string; message: string } }>;
    onMessage: { addListener(fn: (msg: BgState) => void): void };
  };
  tabs: {
    query(q: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number; title?: string; url?: string }>>;
    create(o: { url: string; active: boolean }): Promise<unknown>;
    onActivated?: { addListener(fn: () => void): void };
  };
  permissions: PermissionsApiLike;
};

export interface BgState {
  type?: string;
  status: "disconnected" | "connecting" | "connected" | "error";
  detail?: string;
  nodeOrigin: string;
  nodeId: string;
  sessionToken: string;
  expiresAt: string;
  attachedTabs: AttachedTabInfo[];
}

export type ConnectionViewKind = "connected" | "reconnecting" | "disconnected";

export function classifyConnection(state: Pick<BgState, "status" | "sessionToken" | "detail">): ConnectionViewKind {
  const hasToken = Boolean(state.sessionToken);
  if (state.status === "connected" && hasToken) return "connected";
  if (state.status === "connecting") return "reconnecting";
  if (state.status === "error" && hasToken && !/rejected/i.test(state.detail ?? "")) return "reconnecting";
  return "disconnected";
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

{
  const ver = chrome?.runtime?.getManifest?.()?.version?.trim().replace(/^v(?=\d)/i, "");
  if (ver) {
    const label = `Kheira Browser Extension Beta v${ver}`;
    document.title = label;
    const h1 = document.querySelector<HTMLElement>(".sp-title");
    if (h1) h1.textContent = label;
  }
}

const navChatBtn = $<HTMLButtonElement>("nav-chat-btn");
const navLearnBtn = $<HTMLButtonElement>("nav-learn-btn");
const navLearnDot = $<HTMLSpanElement>("nav-learn-dot");
const newChatBtn = document.getElementById("new-chat-btn") as HTMLButtonElement | null;
const menuBtn = $<HTMLButtonElement>("menu-btn");
const spMenu = $<HTMLDivElement>("sp-menu");
const menuLearnBtn = document.getElementById("menu-learn-btn") as HTMLButtonElement | null;
const menuConnBtn = document.getElementById("menu-conn-btn") as HTMLButtonElement | null;
const menuNewChatBtn = document.getElementById("menu-new-chat-btn") as HTMLButtonElement | null;

const statusRow = $<HTMLButtonElement>("status-row");
const statusDrawer = $<HTMLElement>("status-drawer");
const connDot = $<HTMLSpanElement>("conn-dot");
const connStatus = $<HTMLSpanElement>("conn-status");
const connWhy = $<HTMLParagraphElement>("conn-why");
const connDetailRow = $<HTMLDivElement>("conn-detail-row");
const connDetailDot = $<HTMLSpanElement>("conn-detail-dot");
const connDetailText = $<HTMLSpanElement>("conn-detail-text");
const missionLine = $<HTMLParagraphElement>("mission-line");
let currentMission: AssistMission | null = null;
const reconnectBtn = $<HTMLButtonElement>("reconnect-btn");
const disconnectBtn = $<HTMLButtonElement>("disconnect-btn");
const connectForm = $<HTMLFormElement>("connect-form");
const nodeInput = $<HTMLInputElement>("node-input");
const ticketInput = $<HTMLInputElement>("ticket-input");
const connectBtn = $<HTMLButtonElement>("connect-btn");
const connError = $<HTMLParagraphElement>("conn-error");

const attachBtn = $<HTMLButtonElement>("attach-btn");
const tabList = $<HTMLUListElement>("tab-list");
const tabEmpty = $<HTMLDivElement>("tab-empty");

const chatView = $<HTMLElement>("chat-view");
const learnSection = $<HTMLElement>("learn-section");

const chatLog = $<HTMLDivElement>("chat-log");
const chatStatus = $<HTMLDivElement>("chat-status");
const chatError = $<HTMLParagraphElement>("chat-error");
const chatForm = $<HTMLFormElement>("chat-form");
const chatInput = $<HTMLTextAreaElement>("chat-input");
const chatSend = $<HTMLButtonElement>("chat-send");
const chatSlash = document.getElementById("chat-slash") as HTMLUListElement | null;
const extStorage = typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
mountTextSize(document, spMenu, extStorage);
// Stop takes Send's place while the agent works and the box is empty; typing brings Send back (a next message can queue)
const chatStop = document.createElement("button");
chatStop.id = "chat-stop";
chatStop.className = "assist-send assist-stop-btn";
chatStop.type = "button";
chatStop.textContent = "Stop";
chatStop.hidden = true;
chatStop.addEventListener("click", () => void runChatCommandInPanel({ name: "stop", arg: "" }));
chatSend.after(chatStop);
function syncSendStop(): void {
  chatStop.hidden = !((waiting || remoteWorking) && !chatInput.value.trim());
  chatSend.hidden = !chatStop.hidden;
}
chatInput.addEventListener("input", syncSendStop);
const verboseBtn = document.getElementById("verbose-btn") as HTMLButtonElement | null;

let currentState: BgState = {
  status: "disconnected",
  nodeOrigin: "",
  nodeId: "",
  sessionToken: "",
  expiresAt: "",
  attachedTabs: [],
};
let activeTab: AttachedTabInfo | null = null;
let activeView: "chat" | "learn" = "chat";
let drawerOpen = true;
let lastConnKind: ConnectionViewKind = "disconnected";
let menuOpen = false;

let chatMessages: AssistChatMessage[] = [];
/** The node's chat session as the last poll or New chat told us (a change = New chat pressed elsewhere: start empty too). */
let seenChatSession: string | null = null;
/** A message of this panel is being answered (the "Thinking…" line shows until the answer lands). */
let waiting = false;
// The questions sent here whose answer has not come yet; the owner may send while one runs
const openQuestions = createOpenQuestions();
/** The node says the agent works on something this panel does not wait on (an approval asked, a second window). */
let remoteWorking = false;
/** When this panel first saw the running turn (the status line counts from here until a step has its own time). */
let workStartedAt: number | null = null;
/** The step lines of the running turn (from the poll), and which folded "N steps" lines the owner opened. */
let liveSteps: ChatStepLine[] = [];
/** The reply as far as the node has written it, while the turn runs; `unsupported` once the node says it has no such route. */
let partial = { text: "", seq: 0 };
/** The `partial` a request is out for. A request that never answers holds up its own turn only. */
let partialAsking: typeof partial | null = null;
let partialUnsupported = false;
const openFolds = new Set<string>();
/** Approvals this panel is sending an answer for (their buttons are off meanwhile). */
const deciding = new Set<string>();
let historyLoadedFor = "";
/** K21: the Keep / Drop / Save card of a review, drawn right under the answer that names it (the pages' own card). */
const reviewCards = createSidepanelReviews({ doc: document, node: () => currentState, errorLine: chatError, redraw: () => renderChat() });

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setDot(dot: HTMLElement, status: BgState["status"]): void {
  dot.className = `assist-dot assist-dot-${status === "connected" ? "ok" : status === "connecting" ? "wait" : status === "error" ? "error" : "off"}`;
}

function setMenuOpen(open: boolean): void {
  menuOpen = open;
  spMenu.hidden = !open;
  menuBtn.setAttribute?.("aria-expanded", open ? "true" : "false");
}

function setView(view: "chat" | "learn"): void {
  if (view === "learn") talk.stop();
  activeView = view;
  chatView.hidden = view !== "chat";
  learnSection.hidden = view !== "learn";
  navChatBtn.className = view === "chat" ? "sp-view-tab is-active" : "sp-view-tab";
  navLearnBtn.className = view === "learn" ? "sp-view-tab is-active" : "sp-view-tab";
  navChatBtn.setAttribute?.("aria-selected", view === "chat" ? "true" : "false");
  navLearnBtn.setAttribute?.("aria-selected", view === "learn" ? "true" : "false");
  setMenuOpen(false);
  if (view === "learn") void learnView.refresh();
}

function syncDrawer(): void {
  statusDrawer.hidden = !drawerOpen;
  statusRow.setAttribute?.("aria-expanded", drawerOpen ? "true" : "false");
  statusRow.className = drawerOpen ? "sp-status-bar is-open" : "sp-status-bar";
}

function formatConnectedSummary(state: BgState): string {
  const machine = state.nodeId || state.nodeOrigin || "node";
  const tabs = state.attachedTabs ?? [];
  if (tabs.length === 0) return `Connected, ${machine}, 0 tabs`;
  const first = tabs[0]!;
  const title = first.title || `Tab ${first.tab_id}`;
  return `Connected, ${machine}, ${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"}: ${title}`;
}

function renderState(): void {
  const kind = classifyConnection(currentState);
  if (kind !== lastConnKind) {
    drawerOpen = kind !== "connected";
    lastConnKind = kind;
  }

  setDot(connDot, kind === "reconnecting" ? "connecting" : kind === "connected" ? "connected" : currentState.status);

  connStatus.textContent = kind === "connected" ? formatConnectedSummary(currentState) : kind === "reconnecting" ? "The Kheira add-on is reconnecting" : "Not connected, pair this add-on with a node";
  syncDrawer();

  const machine = currentState.nodeId || currentState.nodeOrigin || "node";
  if (kind === "connected") {
    connWhy.textContent = "";
    connWhy.hidden = true;
    connDetailRow.hidden = false;
    setDot(connDetailDot, "connected");
    connDetailText.textContent = `Connected to ${machine}`;
    reconnectBtn.hidden = true;
    disconnectBtn.hidden = false;
    connectForm.hidden = true;
  } else if (kind === "reconnecting") {
    connWhy.textContent =
      "The Kheira add-on is reconnecting. It restarted (an update or a browser restart), so it is away for a moment. This usually takes under 3 minutes and I reconnect by myself.";
    connWhy.hidden = false;
    connDetailRow.hidden = false;
    setDot(connDetailDot, "connecting");
    connDetailText.textContent = currentState.detail
      ? `Trying ${machine} again… (${currentState.detail})`
      : `Trying ${machine} again…`;
    reconnectBtn.hidden = false;
    disconnectBtn.hidden = !Boolean(currentState.sessionToken);
    connectForm.hidden = true;
  } else {
    const reason = currentState.status === "error" && currentState.detail ? `Not connected (${currentState.detail}). ` : "Not connected. ";
    connWhy.textContent = `${reason}Paste the node address and a pairing ticket from the Operation page. The ticket works for 30 seconds.`;
    connWhy.hidden = false;
    connDetailRow.hidden = true;
    reconnectBtn.hidden = true;
    disconnectBtn.hidden = true;
    connectForm.hidden = false;
  }

  renderTabs(kind);
  learnView.render();
  renderMission();

  const connected = kind === "connected";
  void talk.sync(connected ? currentState.nodeOrigin : "");
  if (connected && currentState.nodeOrigin && historyLoadedFor !== currentState.sessionToken) {
    historyLoadedFor = currentState.sessionToken;
    partialUnsupported = false;
    void loadChatHistory();
  }
  if (activeView === "learn") void learnView.refresh();
  else void learnView.refreshStatus();
}

function renderTabs(kind: ConnectionViewKind = classifyConnection(currentState)): void {
  tabList.textContent = "";
  const tabs = currentState.attachedTabs ?? [];
  tabEmpty.hidden = tabs.length > 0;
  if (tabs.length === 0) {
    tabEmpty.textContent =
      kind === "connected"
        ? 'No tabs attached. Click "Attach this tab" on a tab you want the agent to see.'
        : kind === "reconnecting"
          ? "If the tab is missing after it reconnects, press Attach this tab again."
          : "Connect first. Then attach the tab you want Kheira to see.";
  }

  for (const tab of tabs) {
    const li = el("li", "sp-tab-item");
    const meta = el("div", "sp-tab-meta");
    meta.append(el("span", "sp-tab-name", tab.title || `Tab ${tab.tab_id}`), el("span", "sp-tab-url", tab.url || ""));
    const detachBtn = el("button", "sp-btn sp-btn-sm", "Detach");
    detachBtn.type = "button";
    detachBtn.addEventListener("click", () => {
      void chrome.runtime.sendMessage({ type: "detach_tab", tabId: tab.tab_id }).then((res) => {
        if (res?.state) {
          currentState = res.state;
          renderState();
        }
      });
    });
    li.append(meta, detachBtn);
    tabList.append(li);
  }

  const activeAttached = activeTab ? tabs.some((t) => t.tab_id === activeTab!.tab_id) : false;
  attachBtn.textContent = activeAttached ? "Detach this tab" : "Attach this tab";
  attachBtn.disabled = !activeTab;
}

const talk = createPanelTalk({ doc: document, win: globalThis, extension: chrome, createTalk, submit: (text) => void ask(text, true) });

const learnView = createLearnView({
  doc: document,
  node: () => currentState,
  activeTab: () => activeTab,
  onBackToChat: () => setView("chat"),
  onRecordingChange: (recording) => {
    navLearnDot.hidden = !recording;
  },
  pollChat: () => void pollChat(),
  api: {
    fetchLearnStatus,
    startWatchLearn,
    stopWatchLearn,
    isLearnCapReached,
    formatWatchLearnTimer,
  },
});

/** The node sends an approval's timeout as `deadline` (epoch ms or ISO string), while sidepanel_api's `approvalNote` reads `expires_at`. */
export function withApprovalDeadlines(messages: AssistChatMessage[]): AssistChatMessage[] {
  return messages.map((m) => {
    const a = m.approval as (AssistChatMessage["approval"] & { deadline?: string | number }) | undefined;
    if (!a || a.expires_at || a.deadline == null || a.deadline === "") return m;
    const expiresAt =
      typeof a.deadline === "number"
        ? Number.isFinite(a.deadline)
          ? new Date(a.deadline).toISOString()
          : undefined
        : a.deadline;
    if (!expiresAt) return m;
    return { ...m, approval: { ...a, expires_at: expiresAt } };
  });
}

let lastRenderedKey = "";
let lastRenderedMsgIds = new Set<string>();

function isNearBottom(node: { scrollHeight: number; clientHeight: number; scrollTop: number }): boolean {
  const sh = node.scrollHeight;
  const ch = node.clientHeight;
  if (typeof sh !== "number" || typeof ch !== "number") return true;
  if (sh <= ch) return true;
  const st = typeof node.scrollTop === "number" ? node.scrollTop : 0;
  return sh - ch - st <= 24;
}

/** The chat lines to draw now, with the steps when verbose is on. */
function chatItems(): ChatItem[] {
  const verbose = getVerbose(extStorage, currentMission?.id ?? null);
  syncVerboseBtn(verbose);
  return buildChatItems(withApprovalDeadlines(chatMessages), { thinking: waiting || remoteWorking, deciding, verbose, liveSteps, openFolds });
}

function syncVerboseBtn(on: boolean): void {
  if (!verboseBtn) return;
  verboseBtn.textContent = on ? "Steps: on" : "Steps: off";
  verboseBtn.setAttribute?.("aria-pressed", on ? "true" : "false");
}

/** The one step card of a turn: its lines (text only), under the "N steps" button when the turn is over. */
function stepCard(item: ChatItem, steps: NonNullable<ChatItem["steps"]>): HTMLDivElement {
  const card = el("div", "assist-step-card");
  if (steps.label) {
    const toggle = el("button", "assist-steps-toggle", steps.label);
    toggle.type = "button";
    toggle.setAttribute?.("aria-expanded", steps.open ? "true" : "false");
    toggle.addEventListener("click", () => {
      if (!openFolds.delete(item.key)) openFolds.add(item.key);
      renderChat();
    });
    card.append(toggle);
  }
  if (steps.lines.length > 0) {
    const ul = el("ul", "assist-steps");
    ul.setAttribute?.("aria-label", "What the agent is doing");
    for (const l of steps.lines) ul.append(el("li", `assist-step assist-step-${l.kind}${l.failed ? " assist-step-failed" : ""}`, l.text));
    card.append(ul);
  }
  return card;
}

/** K22: the one live line under the chat (what the agent waits on, for how long), in the words of the Kheira pages' panel. */
function updateStatusLine(): void {
  syncSendStop();
  const working = waiting || remoteWorking;
  talk.setBusy(working);
  const now = Date.now();
  workStartedAt = working ? workStartedAt ?? now : null;
  const approvals = withApprovalDeadlines(chatMessages).filter((m) => approvalIsOpen(m.approval, now)).length;
  const text = formatAssistStatus({ steps: liveSteps, working, approvals, now, startedAt: workStartedAt });
  chatStatus.textContent = text;
  chatStatus.hidden = !text;
}
setInterval(updateStatusLine, 1000);

export function renderChat(prebuiltItems?: ChatItem[], prebuiltKey?: string): void {
  const items = prebuiltItems ?? chatItems();
  const key = prebuiltKey ?? JSON.stringify(items);
  const wasAtBottom = isNearBottom(chatLog);
  const prevScrollTop = chatLog.scrollTop;
  const hasNewMessage = chatMessages.some((m) => !lastRenderedMsgIds.has(m.msg_id));

  chatLog.textContent = "";
  if (items.length === 0) {
    const welcome = el("div", "assist-msg assist-msg-agent");
    welcome.append(el("p", "assist-msg-text", "Attach a tab and ask me to read or act on it."));
    chatLog.append(welcome);
  } else {
    const cards = reviewCards.under(chatMessages);
    for (const it of items) {
      if (it.role === "thinking") {
        chatLog.append(it.steps ? stepCard(it, it.steps) : el("div", "assist-thinking", it.text));
        continue;
      }
      const bubble = el("div", `assist-msg assist-msg-${it.role}${it.approval || it.note ? " assist-msg-approval" : ""}${it.side ? " assist-msg-side" : ""}`);
      if (it.side) bubble.append(el("span", "assist-msg-side-tag", "side note"));
      if (it.tag) bubble.classList?.add(it.tag === "waiting" ? "assist-msg-queued" : "assist-msg-notsent");
      if (it.steps) bubble.append(stepCard(it, it.steps));
      // an approval stays plain: the owner must read exactly what they approve
      bubble.append(it.role === "agent" && !it.approval && !it.note ? drawReply(el("p", "assist-msg-text"), it.text) : el("p", "assist-msg-text", it.text));
      if (it.tag) bubble.append(el("span", "assist-msg-queue-tag", it.tag));
      if (it.note) bubble.append(el("p", "assist-approval-note", it.note));
      if (it.approval) {
        const row = el("div", "assist-approval-actions");
        for (const action of it.approval.actions) {
          const btn = el("button", `sp-btn sp-btn-sm ${action.decision === "approve" ? "sp-btn-primary assist-approve" : "assist-deny"}`, action.label);
          btn.type = "button";
          btn.disabled = it.approval.busy;
          const id = it.approval.request_id;
          btn.addEventListener("click", () => void decideApprovalInChat(id, action.decision));
          row.append(btn);
        }
        bubble.append(row);
      }
      chatLog.append(bubble);
      const card = cards.get(it.key);
      if (card) chatLog.append(card);
    }
  }
  if ((waiting || remoteWorking) && partial.text) {
    const bubble = el("div", "assist-msg assist-msg-agent assist-msg-partial");
    bubble.append(drawReply(el("p", "assist-msg-text assist-partial-text"), partial.text));
    chatLog.append(bubble);
  }
  lastRenderedKey = key;
  lastRenderedMsgIds = new Set(chatMessages.map((m) => m.msg_id));
  updateStatusLine();
  if (wasAtBottom || hasNewMessage) {
    chatLog.scrollTop = chatLog.scrollHeight;
  } else {
    chatLog.scrollTop = prevScrollTop;
  }
}

/** Approve / Deny of an approval message, decided through the node's own approval route with the add-on's session token. */
async function decideApprovalInChat(requestId: string, decision: "approve" | "deny"): Promise<void> {
  if (!currentState.nodeOrigin || !currentState.sessionToken || deciding.has(requestId)) return;
  deciding.add(requestId);
  chatError.textContent = "";
  renderChat();
  try {
    const out = await decideChatApproval({ nodeOrigin: currentState.nodeOrigin, sessionToken: currentState.sessionToken, requestId, decision });
    applyApprovalDecision(chatMessages, requestId, out);
  } catch (err) {
    // the first answer wins: a page may have answered already, the next read shows what it chose
    chatError.textContent = (err as Error).message;
  }
  deciding.delete(requestId);
  renderChat();
  await pollChat();
}

/** Takes what the node says into the chat: approvals that wait or were answered elsewhere, and whether the agent works. */
export function applyPoll(view: { messages: AssistChatMessage[]; working: boolean; live?: boolean; session_id?: string; steps?: ChatStepLine[] }): void {
  const r = applyChatPoll({ messages: chatMessages, seen: seenChatSession, cut: missionLineCut }, view, waiting);
  chatMessages = r.messages;
  seenChatSession = r.seen;
  missionLineCut = r.cut;
  missionLive = view.live === true; // R165: the selected mission is still talking: ask again every few seconds
  const workingChanged = r.working !== remoteWorking;
  remoteWorking = r.working;
  liveSteps = r.steps; // R124: the live lines ride on this same poll
  const items = chatItems();
  const key = JSON.stringify(items);
  if (r.changed || workingChanged || key !== lastRenderedKey) {
    renderChat(items, key);
  }
}

let missionLive = false;
let missionLineCut = "";
let pollInFlight = false;
async function pollChat(): Promise<void> {
  if (!currentState.nodeOrigin || !currentState.sessionToken || currentState.status !== "connected" || pollInFlight) return;
  pollInFlight = true;
  try {
    applyPoll(
      await fetchAssistView({
        nodeOrigin: currentState.nodeOrigin,
        sessionToken: currentState.sessionToken,
        missionId: currentMission?.id ?? null,
        sessionId: getAssistSessionId(extStorage, currentMission?.id ?? null),
      }),
    );
  } catch {
    /* the next poll tries again */
  } finally {
    pollInFlight = false;
  }
}

// While the agent works or an approval waits, ask the node every 1.5 s so Approve / Deny show up before the answer arrives.
// An approval open longer than a minute is asked about at most every 5 s; an ended one keeps nothing polling.
let lastChatPollAt = 0;
setInterval(() => {
  const now = Date.now();
  const every = chatPollDelayMs(chatMessages, { waiting, remoteWorking, nowMs: now, live: missionLive });
  if (every > 0 && now - lastChatPollAt >= every - 100) {
    lastChatPollAt = now;
    void pollChat();
  }
}, 1500);

// While a turn runs the reply shows as it is written
async function pollPartial(): Promise<void> {
  if (!waiting && !remoteWorking) {
    partial = { text: "", seq: 0 };
    return;
  }
  if (!currentState.nodeOrigin || !currentState.sessionToken || currentState.status !== "connected" || partialAsking === partial || partialUnsupported) return;
  const asked = (partialAsking = partial);
  try {
    const r = await fetchAssistPartial({
      nodeOrigin: currentState.nodeOrigin,
      sessionToken: currentState.sessionToken,
      missionId: currentMission?.id ?? null,
      sessionId: getAssistSessionId(extStorage, currentMission?.id ?? null),
      since: asked.seq,
    });
    if (partial !== asked || (!waiting && !remoteWorking)) return; // the turn or the chat changed meanwhile
    if (!r) {
      partialUnsupported = true;
      return;
    }
    const next = r.active ? { text: r.say ?? asked.text, seq: Math.max(asked.seq, r.seq) } : { text: "", seq: 0 };
    partial = next;
    if (next.text !== asked.text) renderChat();
  } catch {
    /* the next poll tries again */
  } finally {
    if (partialAsking === asked) partialAsking = null;
  }
}
setInterval(() => void pollPartial(), 250);

async function refreshActiveTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab =
    tab && typeof tab.id === "number"
      ? { tab_id: tab.id, title: tab.title ?? "", url: tab.url ?? "" }
      : null;
  renderTabs();
  learnView.render();
  if (activeView === "learn") void learnView.refresh();
  else void learnView.refreshStatus();
}

function renderMission(): void {
  missionLine.textContent = currentState.status === "connected" ? missionLabel(currentMission) : "";
}

/** Reads the node's selected mission (the one attached tabs belong to); a switch on the Operation page shows here. */
async function refreshMission(): Promise<void> {
  if (!currentState.nodeOrigin || !currentState.sessionToken) return;
  try {
    const res = await pollAssistMission({
      nodeOrigin: currentState.nodeOrigin,
      sessionToken: currentState.sessionToken,
      currentMission,
      storage: extStorage,
    });
    currentMission = res.mission;
    if (res.changed && res.messages) chatMessages = res.messages;
    renderMission();
    if (res.changed) renderChat();
    applyPoll(res.view); // an approval that appears while the chat is idle shows up here (every 5 s)
  } catch {
    /* the next poll tries again */
  }
}
setInterval(() => void refreshMission(), 5000);
setInterval(() => learnView.tick(), 1000);

async function loadChatHistory(): Promise<void> {
  if (!currentState.nodeOrigin) return;
  try {
    let v = await fetchAssistView({
      nodeOrigin: currentState.nodeOrigin,
      sessionToken: currentState.sessionToken,
    });
    currentMission = v.mission;
    const storedSid = getAssistSessionId(extStorage, currentMission?.id ?? null);
    if (storedSid) {
      v = await fetchAssistView({
        nodeOrigin: currentState.nodeOrigin,
        sessionToken: currentState.sessionToken,
        missionId: currentMission?.id ?? null,
        sessionId: storedSid,
      });
    }
    chatMessages = v.messages;
    if (v.session_id) seenChatSession = v.session_id; // D101
    renderMission();
    chatError.textContent = "";
    renderChat();
  } catch (err) {
    chatError.textContent = (err as Error).message;
  }
}

let chatGeneration = 0;
async function startNewChat(): Promise<void> {
  talk.stop();
  chatGeneration += 1; // D101 review: a reply still on its way from before New chat is dropped
  openQuestions.reset();
  if (currentState.nodeOrigin) {
    // The panel always gets a fresh session (a node that could not save New chat, e.g. Windows EPERM, must not leave the
    // old messages on screen with a raw error); startNewChatSession keeps the id in storage for every later read and send
    const res = await startNewChatSession({
      nodeOrigin: currentState.nodeOrigin,
      sessionToken: currentState.sessionToken,
      missionId: currentMission?.id ?? null,
      storage: extStorage,
    });
    if (!res.supported) {
      if (newChatBtn) {
        newChatBtn.hidden = true;
        newChatBtn.disabled = true;
      }
      chatError.textContent = "New chat is not supported on this node.";
      return;
    }
    seenChatSession = res.session_id; // D101: our own New chat is not a change another window made
  } else {
    resetAssistSessionId(extStorage, currentMission?.id ?? null);
  }
  missionLineCut = newestMissionLine(chatMessages, missionLineCut); // R165: the mission lines shown so far stay hidden
  chatMessages = [];
  liveSteps = [];
  partial = { text: "", seq: 0 };
  chatError.textContent = "";
  renderChat();
}

navChatBtn.addEventListener("click", () => setView("chat"));
navLearnBtn.addEventListener("click", () => setView("learn"));
newChatBtn?.addEventListener("click", () => {
  setMenuOpen(false);
  void startNewChat();
});
menuBtn.addEventListener("click", (ev) => {
  ev.stopPropagation?.();
  setMenuOpen(!menuOpen);
});
menuLearnBtn?.addEventListener("click", () => setView("learn"));
menuConnBtn?.addEventListener("click", () => {
  drawerOpen = true;
  syncDrawer();
  setMenuOpen(false);
});
menuNewChatBtn?.addEventListener("click", () => {
  setMenuOpen(false);
  void startNewChat();
});
// v1.3.1 (t_5eaf44e9): X and Escape close Chrome's side panel by closing its document. The attached tabs and the node
// session live in the service worker, so nothing is detached and nothing is sent.
document.getElementById("close-panel-btn")?.addEventListener("click", () => window.close());
document.addEventListener?.("keydown", (e) => {
  if (e.key !== "Escape" || e.defaultPrevented || e.isComposing || e.repeat) return;
  if (menuOpen) setMenuOpen(false);
  else window.close();
});
document.addEventListener?.("click", (ev) => {
  if (!menuOpen) return;
  const target = ev.target as Node | null;
  if (target && !spMenu.contains?.(target) && !menuBtn.contains?.(target)) setMenuOpen(false);
});
statusRow.addEventListener("click", () => {
  drawerOpen = !drawerOpen;
  syncDrawer();
});
verboseBtn?.addEventListener("click", () => {
  setVerbose(extStorage, currentMission?.id ?? null, !getVerbose(extStorage, currentMission?.id ?? null));
  renderChat();
});

/** /stop, /steer and /btw (and /new): their own requests, so they work while the agent is busy and never wait for its turn. */
async function runChatCommandInPanel(cmd: { name: "new" | "stop" | "steer" | "btw" | "verbose"; arg: string }): Promise<void> {
  closeSlash();
  chatError.textContent = "";
  chatInput.value = "";
  if (cmd.name === "new") return startNewChat();
  if (cmd.name === "verbose") {
    // A local setting, never sent to the node
    const answer = verboseAnswer(cmd.arg, getVerbose(extStorage, currentMission?.id ?? null));
    if (answer.next !== undefined) setVerbose(extStorage, currentMission?.id ?? null, answer.next);
    chatMessages.push({ msg_id: `cmd-${Date.now()}`, role: "agent", text: answer.say, at: new Date().toISOString() });
    renderChat();
    return;
  }
  if ((cmd.name === "steer" || cmd.name === "btw") && !cmd.arg) {
    chatMessages.push({ msg_id: `cmd-${Date.now()}`, role: "agent", text: commandUsage(cmd.name), at: new Date().toISOString() });
    renderChat();
    return;
  }
  const side = cmd.name === "btw";
  const ownerId = `local-cmd-${Date.now()}`;
  // /steer shows only its own "steering: <text>" line; /stop and /btw show what the owner typed first
  if (cmd.name !== "steer") chatMessages.push({ msg_id: ownerId, role: "owner", text: `/${cmd.name}${cmd.arg ? ` ${cmd.arg}` : ""}`, ...(side ? { side: true } : {}), at: new Date().toISOString() });
  renderChat();
  const gen = chatGeneration;
  try {
    const out = await sendChatCommand({
      nodeOrigin: currentState.nodeOrigin,
      sessionToken: currentState.sessionToken,
      command: cmd.name,
      text: cmd.arg,
      missionId: currentMission?.id ?? null,
      sessionId: getAssistSessionId(extStorage, currentMission?.id ?? null),
    });
    if (gen !== chatGeneration) return;
    const o = chatMessages.find((m) => m.msg_id === ownerId);
    if (o) o.msg_id = `${out.msg_id}o`;
    if (!chatMessages.some((m) => m.msg_id === out.msg_id)) chatMessages.push({ msg_id: out.msg_id, role: "agent", text: out.say, ...(out.side ? { side: true } : {}), at: new Date().toISOString() });
  } catch (err) {
    chatError.textContent = (err as Error).message;
  }
  renderChat();
  void pollChat();
}

let slashShown: ReturnType<typeof slashMatches> = [];
let slashIdx = 0;
function closeSlash(): void {
  slashShown = [];
  if (chatSlash) {
    chatSlash.textContent = "";
    chatSlash.hidden = true;
  }
}
function drawSlash(): void {
  if (!chatSlash) return;
  if (slashShown.length === 0) return closeSlash();
  chatSlash.textContent = "";
  slashShown.forEach((c, i) => {
    const li = el("li", "");
    li.setAttribute?.("role", "option");
    li.setAttribute?.("aria-selected", i === slashIdx ? "true" : "false");
    li.append(el("span", "sp-slash-use", c.usage), el("span", "sp-slash-line", c.line));
    li.addEventListener("mousedown", (ev) => ev.preventDefault());
    li.addEventListener("click", () => pickSlash(i));
    chatSlash.append(li);
  });
  chatSlash.hidden = false;
}
function pickSlash(i: number): void {
  const c = slashShown[i];
  if (!c) return;
  chatInput.value = `/${c.name} `;
  closeSlash();
  chatInput.focus?.();
}
chatInput.addEventListener("input", () => {
  slashShown = slashMatches(chatInput.value);
  slashIdx = 0;
  drawSlash();
});

connectForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  connError.textContent = "";
  connectBtn.disabled = true;
  try {
    const { nodeOrigin, ticket } = parseConnectInput(nodeInput.value, ticketInput.value);
    const granted = await requestNodeHostPermission(nodeOrigin, chrome.permissions);
    if (!granted) {
      throw new Error(`Host permission denied for ${nodeOrigin}`);
    }
    const res = await chrome.runtime.sendMessage({ type: "pair", nodeOrigin, ticket });
    if (!res?.ok) {
      throw new Error(res?.error?.message ?? "Pairing failed");
    }
    if (res.state) currentState = res.state;
    ticketInput.value = "";
    renderState();
  } catch (err) {
    connError.textContent = (err as Error).message;
  } finally {
    connectBtn.disabled = false;
  }
});

reconnectBtn.addEventListener("click", async () => {
  connError.textContent = "";
  reconnectBtn.disabled = true;
  try {
    const res = await chrome.runtime.sendMessage({ type: "reconnect" });
    if (res?.ok && res.state) {
      currentState = res.state;
    } else {
      const stateRes = await chrome.runtime.sendMessage({ type: "get_state" });
      if (stateRes?.ok && stateRes.state) currentState = stateRes.state;
    }
    renderState();
  } finally {
    reconnectBtn.disabled = false;
  }
});

disconnectBtn.addEventListener("click", async () => {
  connError.textContent = "";
  const res = await chrome.runtime.sendMessage({ type: "disconnect" });
  if (res?.state) currentState = res.state;
  historyLoadedFor = "";
  chatMessages = [];
  openQuestions.reset();
  remoteWorking = false;
  liveSteps = [];
  partial = { text: "", seq: 0 };
  renderState();
  renderChat();
});

attachBtn.addEventListener("click", async () => {
  if (!activeTab) return;
  connError.textContent = "";
  const isAttached = currentState.attachedTabs.some((t) => t.tab_id === activeTab!.tab_id);
  const res = await chrome.runtime.sendMessage({
    type: isAttached ? "detach_tab" : "attach_tab",
    tabId: activeTab.tab_id,
  });
  if (!res?.ok) {
    connError.textContent = res?.error?.message ?? "Tab action failed";
    return;
  }
  if (res.state) currentState = res.state;
  renderState();
});

chatForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  if (text) await ask(text, false);
});

/** One question to the agent, typed or spoken in Talk. Speech is never a command and leaves a typed draft alone. */
async function ask(text: string, spoken: boolean): Promise<void> {
  if (!currentState.nodeOrigin || !currentState.sessionToken) {
    chatError.textContent = "Connect to a node first.";
    return;
  }
  const cmd = spoken ? null : parseChatCommand(text);
  if (cmd) return runChatCommandInPanel(cmd);
  chatError.textContent = "";
  if (!spoken) chatInput.value = "";
  // Send stays on while an answer runs; this question is sent at once and drawn "waiting" when an
  // earlier one is still being answered (the node queues it and answers in order)
  const question = openQuestions.ask(chatMessages, text);
  waiting = true; // R109: "Thinking…" until the answer lands
  renderChat();
  const gen = chatGeneration;

  try {
    await refreshActiveTab();
    const reply = await sendAssistMessage({
      nodeOrigin: currentState.nodeOrigin,
      sessionToken: currentState.sessionToken,
      text,
      missionId: currentMission?.id ?? null,
      sessionId: getAssistSessionId(extStorage, currentMission?.id ?? null),
      context: {
        attached_tabs: currentState.attachedTabs,
        active_tab: activeTab,
      },
    });
    if (reply.mission !== undefined && (reply.mission?.id ?? "") !== (currentMission?.id ?? "")) {
      currentMission = reply.mission?.id ? { ...reply.mission, name: reply.mission.name ?? currentMission?.name } : null;
      renderMission();
    }
    if (gen !== chatGeneration) return; // D101 review: New chat was pressed while this turn ran
    // The answer keeps its steps (the node's full list, else the last lines this panel saw)
    const steps = reply.steps?.length ? reply.steps : liveSteps;
    // each answer goes right under its own question, also when later questions were sent meanwhile
    openQuestions.answer(chatMessages, question, {
      msg_id: reply.msg_id,
      role: "agent",
      ...(steps.length ? { steps } : {}),
      text: reply.say,
      at: new Date().toISOString(),
    });
    talk.reply(reply.say, spoken);
  } catch (err) {
    if (gen === chatGeneration) talk.reply("", spoken);
    // a 409 (too many waiting) marks the question's own line "not sent"; anything else is the error line, as before
    const e = err as Error & { code?: string };
    if (gen !== chatGeneration || !openQuestions.fail(question, e.code, e.message)) chatError.textContent = e.message;
  } finally {
    if (gen === chatGeneration) openQuestions.settle(question);
    waiting = openQuestions.busy();
    if (!waiting) {
      liveSteps = [];
      partial = { text: "", seq: 0 };
    }
    renderChat();
  }
}

chatInput.addEventListener("keydown", (e) => {
  if (slashShown.length > 0 && !e.isComposing) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      slashIdx = (slashIdx + (e.key === "ArrowDown" ? 1 : slashShown.length - 1)) % slashShown.length;
      drawSlash();
      return;
    }
    // Enter on a whole command ("/stop", "/new") runs it; on a part ("/s") it completes the pick
    if ((e.key === "Enter" && !e.shiftKey && !parseChatCommand(chatInput.value)) || e.key === "Tab") {
      e.preventDefault();
      pickSlash(slashIdx);
      return;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeSlash();
      return;
    }
  }
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    chatForm.requestSubmit();
  }
});

chrome.runtime.onMessage.addListener((msg) => {
  if (msg?.type === "state_update") {
    currentState = msg;
    renderState();
  }
});

chrome.tabs.onActivated?.addListener(() => {
  void refreshActiveTab();
});

void (async () => {
  setView("chat");
  renderState();
  renderChat();
  await refreshActiveTab();
  const res = await chrome.runtime.sendMessage({ type: "get_state" });
  if (res?.ok && res.state) {
    currentState = res.state;
    renderState();
  }
})();
