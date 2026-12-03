// R99a (v0.11.4): the node asks this extension to open an address in a normal tab of the owner's real browser and attach
// it (the owner's profile, already signed in, so Google sign-in does not refuse it). Only http and https are opened
// (validateNavUrl, the same rule as the navigate action).

import type { ChromeApiLike, DebuggerTabDriver } from "./debugger_driver.ts";
import { ExtError, validateNavUrl, type AttachedTabInfo } from "./protocol.ts";

export const OPEN_TAB_LOAD_TIMEOUT_MS = 15_000;
const OPEN_TAB_POLL_MS = 150;

export interface OpenRealTabOptions {
  /** Test seam: the wait between two looks at the tab. */
  sleep?: (ms: number) => Promise<void>;
  /** How long to wait for the page to finish loading before attaching anyway. */
  loadTimeoutMs?: number;
  pollMs?: number;
}

/**
 * Creates a normal active tab for `rawUrl`, waits for it to load (up to the timeout; a slow page is attached anyway),
 * and attaches it exactly as the owner's own "attach" does (DebuggerTabDriver.attachTab, which reports tab_attached).
 */
export async function openRealTab(
  chrome: ChromeApiLike,
  driver: Pick<DebuggerTabDriver, "attachTab">,
  rawUrl: string,
  opts: OpenRealTabOptions = {},
): Promise<AttachedTabInfo> {
  const url = validateNavUrl(rawUrl);
  if (!chrome.tabs.create) throw new ExtError("E_BAD_REQUEST", "this browser cannot open a tab from the add-on");
  const created = await chrome.tabs.create({ url, active: true });
  if (typeof created.id !== "number") throw new ExtError("E_INTERNAL", "the browser did not open the tab");
  const tabId = created.id;

  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? OPEN_TAB_POLL_MS;
  const deadline = Date.now() + (opts.loadTimeoutMs ?? OPEN_TAB_LOAD_TIMEOUT_MS);
  let loaded = created.status === "complete";
  while (!loaded && Date.now() < deadline) {
    await sleep(pollMs);
    try {
      loaded = (await chrome.tabs.get(tabId)).status === "complete";
    } catch {
      throw new ExtError("detached", "the tab was closed before it finished opening");
    }
  }
  return driver.attachTab(tabId);
}

// ---- D67 (Kheira v1.0.1): attach the tab the browser was started on ----

export const ATTACH_LOOK_TIMEOUT_MS = 6_000;

export interface AttachExistingTabOptions extends OpenRealTabOptions {
  /** How long to keep looking for the tab (the browser may still be starting); default 6 s. */
  findTimeoutMs?: number;
}

type TabRow = { id?: number; url?: string; pendingUrl?: string; status?: string };

/** The address without its #fragment and trailing slash, for comparing a tab's address with the one asked for; "" when it is not a web address. */
function addressKey(raw: string | undefined): string {
  if (!raw) return "";
  try {
    const u = new URL(raw);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    return `${u.origin}${u.pathname.replace(/\/+$/, "")}${u.search}`;
  } catch {
    return "";
  }
}

const siteOf = (raw: string | undefined): string => {
  try {
    return new URL(raw ?? "").hostname.replace(/^www\./i, "").toLowerCase();
  } catch {
    return "";
  }
};

const newest = (tabs: TabRow[]): TabRow | undefined => tabs.filter((t) => typeof t.id === "number").sort((a, b) => (b.id as number) - (a.id as number))[0];

/**
 * D67: the node started the browser ON `rawUrl`, so the tab is already there: finds it by its address (exact address first, the
 * tab's pending address while it loads; the newest if several), waits for it to load, and attaches it exactly as the owner's own
 * "attach" does. Creates no tab. If the exact address never shows (the page redirected), the newest tab of the same site is used
 * once the looks run out; none at all answers E_NOT_FOUND so the node can open it the old way.
 */
export async function attachExistingTab(
  chrome: ChromeApiLike,
  driver: Pick<DebuggerTabDriver, "attachTab">,
  rawUrl: string,
  opts: AttachExistingTabOptions = {},
): Promise<AttachedTabInfo> {
  const url = validateNavUrl(rawUrl);
  const query = (chrome.tabs as { query?: (q: Record<string, never>) => Promise<TabRow[]> }).query;
  if (!query) throw new ExtError("E_BAD_REQUEST", "this browser cannot list its tabs from the add-on");
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? OPEN_TAB_POLL_MS;
  const looks = Math.max(1, Math.ceil((opts.findTimeoutMs ?? ATTACH_LOOK_TIMEOUT_MS) / pollMs));
  const want = addressKey(url);
  let found: TabRow | undefined;
  let last: TabRow[] = [];
  for (let i = 0; i < looks && !found; i++) {
    last = await query.call(chrome.tabs, {});
    found = newest(last.filter((t) => addressKey(t.url) === want || addressKey(t.pendingUrl) === want));
    if (!found && i < looks - 1) await sleep(pollMs);
  }
  if (!found) {
    const site = siteOf(url);
    found = site ? newest(last.filter((t) => siteOf(t.url) === site || siteOf(t.pendingUrl) === site)) : undefined;
  }
  if (!found || typeof found.id !== "number") throw new ExtError("E_NOT_FOUND", "the browser has no tab on that address");
  const tabId = found.id;

  const deadline = Date.now() + (opts.loadTimeoutMs ?? OPEN_TAB_LOAD_TIMEOUT_MS);
  let loaded = found.status === "complete";
  while (!loaded && Date.now() < deadline) {
    await sleep(pollMs);
    try {
      loaded = (await chrome.tabs.get(tabId)).status === "complete";
    } catch {
      throw new ExtError("detached", "the tab was closed before it finished opening");
    }
  }
  return driver.attachTab(tabId);
}

// ---- R107 (Kheira v1.0.1): attach the app window an installed Edge/Chrome app opened ----

/**
 * R107: the node cannot name the tab of an installed app (`msedge --app-id=<id>` has no address), so it asks with a marker
 * address on this reserved host (the node has its own copy of the name: aux-node/mission openapp/auto.ts APP_WINDOW_HOST). It reaches the
 * add-on as an open_tab or attach_tab request; the add-on never opens a tab for it, it attaches the app window opened since `since`.
 */
export const APP_WINDOW_HOST = "kheira-app-window.invalid";

export function parseAppWindowRequest(rawUrl: string): { since: number; appId: string | null } | null {
  try {
    const u = new URL(rawUrl);
    if (u.hostname !== APP_WINDOW_HOST) return null;
    const since = Number(u.searchParams.get("since"));
    return { since: Number.isFinite(since) && since > 0 ? since : 0, appId: u.searchParams.get("app") || null };
  } catch {
    return null;
  }
}

/**
 * Remembers when each tab was created (the tabs API gives no creation time), so "opened after the launch" can be answered.
 * Register it at the top of the service worker: the browser wakes the worker for a tab created while it slept.
 */
export function createTabClock(chrome: ChromeApiLike): { createdAt(tabId: number): number | undefined } {
  const at = new Map<number, number>();
  (chrome.tabs as { onCreated?: { addListener(fn: (tab: { id?: number }) => void): void } }).onCreated?.addListener((tab) => {
    if (typeof tab.id === "number") at.set(tab.id, Date.now());
  });
  (chrome.tabs as { onRemoved?: { addListener(fn: (id: number) => void): void } }).onRemoved?.addListener((id) => at.delete(id));
  return { createdAt: (id) => at.get(id) };
}

export interface AttachAppWindowOptions extends AttachExistingTabOptions {
  /** When each tab was created (see createTabClock); without it every app-window tab counts as new and the newest wins. */
  createdAt?: (tabId: number) => number | undefined;
}

/**
 * Attaches the tab of the app window the browser opened after `since` (an installed Edge/Chrome app: its window is of type
 * "app", some browsers say "popup"), exactly as the owner's own "attach" does. Looks again while the window may still be
 * showing. If no new window shows up (the app was already open and only came to the front) the newest app-window tab is
 * attached. Creates no tab. No app window at all answers E_NOT_FOUND.
 */
export async function attachAppWindow(
  chrome: ChromeApiLike,
  driver: Pick<DebuggerTabDriver, "attachTab">,
  rawUrl: string,
  opts: AttachAppWindowOptions = {},
): Promise<AttachedTabInfo> {
  const req = parseAppWindowRequest(rawUrl);
  if (!req) throw new ExtError("E_BAD_REQUEST", "that is not an app window request");
  const query = (chrome.tabs as { query?: (q: Record<string, unknown>) => Promise<TabRow[]> }).query;
  if (!query) throw new ExtError("E_BAD_REQUEST", "this browser cannot list its tabs from the add-on");
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = opts.pollMs ?? OPEN_TAB_POLL_MS;
  const looks = Math.max(1, Math.ceil((opts.findTimeoutMs ?? ATTACH_LOOK_TIMEOUT_MS) / pollMs));
  // a little slack: the tab is created a moment before the node's own clock reading is compared with ours
  const isNew = (t: TabRow): boolean => {
    const at = opts.createdAt && typeof t.id === "number" ? opts.createdAt(t.id) : undefined;
    return opts.createdAt ? at !== undefined && at >= req.since - 2_000 : true;
  };
  let found: TabRow | undefined;
  let appTabs: TabRow[] = [];
  for (let i = 0; i < looks && !found; i++) {
    appTabs = await query.call(chrome.tabs, { windowType: "app" });
    const popups = await query.call(chrome.tabs, { windowType: "popup" });
    found = newest([...appTabs, ...popups].filter(isNew));
    if (!found && i < looks - 1) await sleep(pollMs);
  }
  // no new window: the app was already open, so the newest app window is the one meant
  found ??= newest(appTabs);
  if (!found || typeof found.id !== "number") throw new ExtError("E_NOT_FOUND", "the browser has no app window to attach");
  const tabId = found.id;

  const deadline = Date.now() + (opts.loadTimeoutMs ?? OPEN_TAB_LOAD_TIMEOUT_MS);
  let loaded = found.status === "complete";
  while (!loaded && Date.now() < deadline) {
    await sleep(pollMs);
    try {
      loaded = (await chrome.tabs.get(tabId)).status === "complete";
    } catch {
      throw new ExtError("detached", "the app window was closed before it could be attached");
    }
  }
  return driver.attachTab(tabId);
}
