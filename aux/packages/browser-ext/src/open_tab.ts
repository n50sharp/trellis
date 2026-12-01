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
