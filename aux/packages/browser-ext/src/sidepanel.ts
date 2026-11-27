// Side panel UI controller: Connect/Pair, Attach/Detach tab, and Agent Chat (screen: "browser").

import { type AttachedTabInfo, parseConnectInput } from "./protocol.ts";
import {
  type AssistChatMessage,
  fetchAssistView,
  getAssistSessionId,
  missionLabel,
  type AssistMission,
  type PermissionsApiLike,
  pollAssistMission,
  requestNodeHostPermission,
  resetAssistSessionId,
  sendAssistMessage,
  setAssistSessionId,
  startNewAssistChat,
} from "./sidepanel_api.ts";

declare const chrome: {
  runtime: {
    getManifest?(): { version?: string };
    sendMessage(msg: unknown): Promise<{ ok: boolean; state?: BgState; error?: { code: string; message: string } }>;
    onMessage: { addListener(fn: (msg: BgState) => void): void };
  };
  tabs: {
    query(q: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number; title?: string; url?: string }>>;
    onActivated?: { addListener(fn: () => void): void };
  };
  permissions: PermissionsApiLike;
};

interface BgState {
  type?: string;
  status: "disconnected" | "connecting" | "connected" | "error";
  detail?: string;
  nodeOrigin: string;
  nodeId: string;
  sessionToken: string;
  expiresAt: string;
  attachedTabs: AttachedTabInfo[];
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

{
  const ver = chrome?.runtime?.getManifest?.()?.version?.trim().replace(/^v(?=\d)/i, "");
  if (ver) {
    const label = `Trellis Browser Extension Beta v${ver}`;
    document.title = label;
    const h1 = document.querySelector<HTMLElement>(".sp-title");
    if (h1) h1.textContent = label;
  }
}

const connDot = $<HTMLSpanElement>("conn-dot");
const connStatus = $<HTMLSpanElement>("conn-status");
const missionLine = $<HTMLParagraphElement>("mission-line");
let currentMission: AssistMission | null = null;
const disconnectBtn = $<HTMLButtonElement>("disconnect-btn");
const connectForm = $<HTMLFormElement>("connect-form");
const nodeInput = $<HTMLInputElement>("node-input");
const ticketInput = $<HTMLInputElement>("ticket-input");
const connectBtn = $<HTMLButtonElement>("connect-btn");
const connError = $<HTMLParagraphElement>("conn-error");

const attachBtn = $<HTMLButtonElement>("attach-btn");
const tabList = $<HTMLUListElement>("tab-list");
const tabEmpty = $<HTMLDivElement>("tab-empty");

const chatDot = $<HTMLSpanElement>("chat-dot");
const chatLog = $<HTMLDivElement>("chat-log");
const chatError = $<HTMLParagraphElement>("chat-error");
const chatForm = $<HTMLFormElement>("chat-form");
const chatInput = $<HTMLTextAreaElement>("chat-input");
const chatSend = $<HTMLButtonElement>("chat-send");
const extStorage = typeof globalThis.localStorage !== "undefined" ? globalThis.localStorage : null;
const newChatBtn = (() => {
  const existing = document.getElementById("new-chat-btn") as HTMLButtonElement | null;
  if (existing) return existing;
  const header = chatDot.closest(".assist-header") ?? document.querySelector(".assist-panel .assist-header");
  if (!header) return null;
  const btn = document.createElement("button");
  btn.id = "new-chat-btn";
  btn.type = "button";
  btn.className = "sp-btn sp-btn-sm assist-new-chat";
  btn.textContent = "New chat";
  header.append(btn);
  return btn;
})();

let currentState: BgState = {
  status: "disconnected",
  nodeOrigin: "",
  nodeId: "",
  sessionToken: "",
  expiresAt: "",
  attachedTabs: [],
};
let activeTab: AttachedTabInfo | null = null;
let chatMessages: AssistChatMessage[] = [];
let historyLoadedFor = "";

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setDot(dot: HTMLElement, status: BgState["status"]): void {
  dot.className = `assist-dot assist-dot-${status === "connected" ? "ok" : status === "connecting" ? "wait" : status === "error" ? "error" : "off"}`;
}

function renderState(): void {
  setDot(connDot, currentState.status);
  setDot(chatDot, currentState.status);

  const connected = Boolean(currentState.sessionToken && currentState.status !== "disconnected");
  disconnectBtn.hidden = !connected;
  connectForm.hidden = connected;

  if (currentState.status === "connected") {
    connStatus.textContent = `Connected to ${currentState.nodeId || currentState.nodeOrigin}`;
  } else if (currentState.status === "connecting") {
    connStatus.textContent = currentState.detail || "Connecting…";
  } else if (currentState.status === "error") {
    connStatus.textContent = currentState.detail || "Connection error";
  } else {
    connStatus.textContent = "Disconnected";
  }

  renderTabs();
  renderMission();
  if (connected && currentState.nodeOrigin && historyLoadedFor !== currentState.sessionToken) {
    historyLoadedFor = currentState.sessionToken;
    void loadChatHistory();
  }
}

function renderTabs(): void {
  tabList.textContent = "";
  const tabs = currentState.attachedTabs ?? [];
  tabEmpty.hidden = tabs.length > 0;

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

function renderChat(): void {
  chatLog.textContent = "";
  if (chatMessages.length === 0) {
    const welcome = el("div", "assist-msg assist-msg-agent");
    welcome.append(el("p", "assist-msg-text", "Attach a tab and ask me to read or act on it."));
    chatLog.append(welcome);
  } else {
    for (const m of chatMessages) {
      const bubble = el("div", `assist-msg assist-msg-${m.role === "owner" ? "owner" : "agent"}`);
      bubble.append(el("p", "assist-msg-text", m.text));
      chatLog.append(bubble);
    }
  }
  chatLog.scrollTop = chatLog.scrollHeight;
}

async function refreshActiveTab(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab =
    tab && typeof tab.id === "number"
      ? { tab_id: tab.id, title: tab.title ?? "", url: tab.url ?? "" }
      : null;
  renderTabs();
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
  } catch {
    /* the next poll tries again */
  }
}
setInterval(() => void refreshMission(), 5000);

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
    renderMission();
    chatError.textContent = "";
    renderChat();
  } catch (err) {
    chatError.textContent = (err as Error).message;
  }
}

newChatBtn?.addEventListener("click", async () => {
  if (currentState.nodeOrigin) {
    try {
      const res = await startNewAssistChat({
        nodeOrigin: currentState.nodeOrigin,
        sessionToken: currentState.sessionToken,
        missionId: currentMission?.id ?? null,
      });
      if (!res.supported) {
        newChatBtn.hidden = true;
        newChatBtn.disabled = true;
        chatError.textContent = "New chat is not supported on this node.";
        return;
      }
      if (res.session_id) {
        setAssistSessionId(extStorage, currentMission?.id ?? null, res.session_id);
      } else {
        resetAssistSessionId(extStorage, currentMission?.id ?? null);
      }
    } catch (err) {
      chatError.textContent = (err as Error).message;
      return;
    }
  } else {
    resetAssistSessionId(extStorage, currentMission?.id ?? null);
  }
  chatMessages = [];
  chatError.textContent = "";
  renderChat();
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

disconnectBtn.addEventListener("click", async () => {
  connError.textContent = "";
  const res = await chrome.runtime.sendMessage({ type: "disconnect" });
  if (res?.state) currentState = res.state;
  historyLoadedFor = "";
  chatMessages = [];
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
  if (!text) return;
  if (!currentState.nodeOrigin || !currentState.sessionToken) {
    chatError.textContent = "Connect to a node first.";
    return;
  }
  chatError.textContent = "";
  chatSend.disabled = true;
  chatInput.value = "";
  chatMessages.push({
    msg_id: `local-${Date.now()}`,
    role: "owner",
    text,
    at: new Date().toISOString(),
  });
  renderChat();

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
    chatMessages.push({
      msg_id: reply.msg_id,
      role: "agent",
      text: reply.say,
      at: new Date().toISOString(),
    });
    renderChat();
  } catch (err) {
    chatError.textContent = (err as Error).message;
  } finally {
    chatSend.disabled = false;
  }
});

chatInput.addEventListener("keydown", (e) => {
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
  renderChat();
  await refreshActiveTab();
  const res = await chrome.runtime.sendMessage({ type: "get_state" });
  if (res?.ok && res.state) {
    currentState = res.state;
    renderState();
  }
})();
