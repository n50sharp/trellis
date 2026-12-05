// Chrome MV3 service worker: pairing, WebSocket session, and chrome.debugger tab driver.

import { type ChromeApiLike, DebuggerTabDriver } from "./debugger_driver.ts";
import { attachAppWindow, attachExistingTab, createTabClock, openRealTab, parseAppWindowRequest } from "./open_tab.ts";
import { type AttachedTabInfo } from "./protocol.ts";
import { BrowserSessionClient, pairWithNode, type SessionStatus } from "./session_client.ts";

declare const chrome: ChromeApiLike & {
  runtime: {
    getManifest(): { version?: string };
    onMessage: {
      addListener(
        fn: (
          msg: Record<string, unknown>,
          sender: unknown,
          sendResponse: (res: unknown) => void,
        ) => boolean | void,
      ): void;
    };
    sendMessage(msg: unknown): Promise<void>;
    /** D67: the browser just started (the service worker is woken for it, so the add-on says hello at once). */
    onStartup?: { addListener(fn: () => void): void };
    onInstalled?: { addListener(fn: () => void): void };
  };
  storage: {
    local: {
      get(keys: string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string[]): Promise<void>;
    };
  };
  sidePanel?: {
    setPanelBehavior(opts: { openPanelOnActionClick: boolean }): Promise<void>;
  };
};

interface StoredSession {
  nodeOrigin: string;
  sessionToken: string;
  nodeId: string;
  expiresAt: string;
}

const STORAGE_KEY = "trellis_browser_session";

let stored: StoredSession | null = null;
let session: BrowserSessionClient | null = null;
let status: SessionStatus = "disconnected";
let statusDetail = "";

// R107: when each tab was created, registered at the top so the browser wakes the worker for a tab opened while it slept
const tabClock = createTabClock(chrome);

const driver = new DebuggerTabDriver({
  chrome,
  onFrame: (frame) => {
    session?.send({ type: "frame", ...frame });
  },
  onTabAttached: (tab) => {
    session?.send({ type: "tab_attached", tab });
    broadcastState();
  },
  // D104: the node reads a tab_attached for a tab it already knows as "this tab's title or address changed"
  onTabUpdated: (tab) => {
    session?.send({ type: "tab_attached", tab });
    broadcastState();
  },
  onTabDetached: (tabId) => {
    session?.send({ type: "tab_detached", tab_id: tabId });
    broadcastState();
  },
  onLearnApiCall: (tabId, call) => {
    session?.send({ type: "learn_api_call", tab_id: tabId, call });
  },
  onLearnRecEvent: (tabId, event) => {
    session?.send({ type: "learn_rec_event", tab_id: tabId, event });
  },
});

function getStatePayload() {
  return {
    type: "state_update",
    status,
    detail: statusDetail,
    nodeOrigin: stored?.nodeOrigin ?? "",
    nodeId: stored?.nodeId ?? "",
    sessionToken: stored?.sessionToken ?? "",
    expiresAt: stored?.expiresAt ?? "",
    attachedTabs: driver.getAttachedTabs(),
  };
}

function broadcastState(): void {
  chrome.runtime.sendMessage(getStatePayload()).catch(() => {});
}

function startSession(cfg: StoredSession): void {
  session?.disconnect();
  const extVersion = chrome.runtime.getManifest?.().version ?? "0.1.0";
  session = new BrowserSessionClient({
    nodeOrigin: cfg.nodeOrigin,
    sessionToken: cfg.sessionToken,
    extVersion,
    getAttachedTabs: (): AttachedTabInfo[] => driver.getAttachedTabs(),
    // D105: a node that just restarted starts with no picture of any tab: the screencasts are started again
    onConnected: () => void driver.resumeLive(),
    onSnapshot: (req) => driver.snapshot(req.tab_id, req.budget),
    onAct: (req) => driver.act(req.tab_id, req.action),
    onShot: (req) => driver.shot(req.tab_id, req.quality),
    // R107: the node's marker address means "attach the app window opened just now" (an installed Edge/Chrome app), never a new tab
    onOpenTab: (req) => (parseAppWindowRequest(req.url) ? attachAppWindow(chrome, driver, req.url, { createdAt: tabClock.createdAt }) : openRealTab(chrome, driver, req.url)),
    onAttachTab: (req) => (parseAppWindowRequest(req.url) ? attachAppWindow(chrome, driver, req.url, { createdAt: tabClock.createdAt }) : attachExistingTab(chrome, driver, req.url)),
    onDetachTab: (req) => driver.detachTab(req.tab_id, "node_released"),
    onLearnApiStart: (req) => driver.startNetCapture(req.tab_id, req.origin),
    onLearnApiStop: (req) => driver.stopNetCapture(req.tab_id),
    onLearnRecStart: (req) => driver.startWatchMe(req.tab_id),
    onLearnRecStop: (req) => driver.stopWatchMe(req.tab_id),
    onStatusChange: (next, detail) => {
      status = next;
      statusDetail = detail ?? "";
      broadcastState();
    },
  });
  session.connect();
}

/**
 * D64: the saved pairing is used as it is: the node decides when a pairing has ended (the owner unpaired, or 7 days with no
 * connection), so the add-on never throws it away by its own clock and keeps retrying with the saved session after a node restart
 * or update. D67: runs the moment the service worker starts (also on browser start), so a just-started browser says hello at once.
 */
async function restoreSession(): Promise<void> {
  if (session && status !== "disconnected" && status !== "error") return;
  const res = await chrome.storage.local.get([STORAGE_KEY]);
  const s = res[STORAGE_KEY] as StoredSession | undefined;
  if (!s?.nodeOrigin || !s?.sessionToken) return;
  stored = s;
  startSession(s);
}

chrome.sidePanel?.setPanelBehavior?.({ openPanelOnActionClick: true }).catch(() => {});
void restoreSession();
chrome.runtime.onStartup?.addListener(() => void restoreSession());
chrome.runtime.onInstalled?.addListener(() => void restoreSession());

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  (async () => {
    switch (msg?.type) {
      case "get_state": {
        sendResponse({ ok: true, state: getStatePayload() });
        return;
      }
      case "pair": {
        const res = await pairWithNode({
          nodeOrigin: String(msg.nodeOrigin ?? ""),
          ticket: String(msg.ticket ?? ""),
        });
        stored = {
          nodeOrigin: res.node_origin,
          sessionToken: res.session_token,
          nodeId: res.node_id,
          expiresAt: res.expires_at,
        };
        await chrome.storage.local.set({ [STORAGE_KEY]: stored });
        startSession(stored);
        sendResponse({ ok: true, state: getStatePayload() });
        return;
      }
      case "disconnect": {
        // D64: the owner unpairs: tell the node to forget the pairing too (it would keep it for 7 days)
        if (session) session.unpair();
        session = null;
        stored = null;
        status = "disconnected";
        statusDetail = "";
        await driver.detachAll("user_disconnect");
        await chrome.storage.local.remove([STORAGE_KEY]);
        broadcastState();
        sendResponse({ ok: true, state: getStatePayload() });
        return;
      }
      case "attach_tab": {
        const tabId = Number(msg.tabId);
        const tab = await driver.attachTab(tabId);
        sendResponse({ ok: true, tab, state: getStatePayload() });
        return;
      }
      case "detach_tab": {
        const tabId = Number(msg.tabId);
        await driver.detachTab(tabId, "user_detached");
        sendResponse({ ok: true, state: getStatePayload() });
        return;
      }
      default:
        sendResponse({ ok: false, error: { code: "E_BAD_REQUEST", message: "Unknown message type" } });
    }
  })().catch((err: Error & { code?: string }) => {
    sendResponse({
      ok: false,
      error: { code: err.code ?? "E_INTERNAL", message: err.message ?? String(err) },
    });
  });
  return true;
});
