// R107 (Kheira v1.0.1): a browser app (an installed Edge/Chrome app: `msedge.exe --app-id=<id>`, no address) on a minion always
// opens in the real browser with the add-on attached, so Kheira can reach it. The line is started as given (a program window the
// desktop helper finds), then the add-on is asked to attach the tab of the app window that opened after the launch. If the add-on
// is not paired, does not connect in time or finds no such window, the app stays open and the answer's `note` says plainly that
// Kheira cannot reach it. D72: a window that is another app's (told by the app's start address; the add-on also refuses to pick between
// windows it cannot tell apart) is never attached and is let go; the note says Kheira could not tell which window is the app's. Shared by the fleet minion (minion.ts) and the minion page (aux-node/minion_pages.ts).
import { AUTO_OPEN_TAB_TOTAL_MS, AUTO_OPEN_TAB_WAIT_MS, appNotReachableNoAnswer, appNotReachableNotSetUp, appWindowNotIdentified } from "./auto.ts";

export interface AttachedApp {
  pane_id: string;
  url?: string;
  title?: string;
  source?: string;
  opened_by?: string;
}

/** Attaches the add-on to the app window opened since `since` (ms); rejects when it cannot. `startUrl`: the app's start address, when known (D72). */
export type AttachApp = (o: { since: number; appId?: string; startUrl?: string; waitMs?: number }) => Promise<AttachedApp>;

/** D72: "match" = this is the started app's window, "mismatch" = it is another app's, "unknown" = nothing to compare it with. */
export type WindowMatch = "match" | "mismatch" | "unknown";

const sameSite = (a: string, b: string): boolean | null => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return null;
  }
};

/**
 * D72: is `tab` (the pane the add-on answered with: its real fields are the page address and title) the window of the app that was
 * started? The browser's tab list names no app id, so the window is told by the app's start address (same site as the window's
 * page). Without a start address there is nothing to compare: "unknown" (the add-on itself then attaches only when exactly one new app
 * window opened, see attachAppWindow in the add-on).
 */
export function appWindowMatches(tab: AttachedApp, want: { startUrl: string | null }): WindowMatch {
  if (!want.startUrl || !tab.url) return "unknown";
  const same = sameSite(tab.url, want.startUrl);
  return same === null ? "unknown" : same ? "match" : "mismatch";
}

/** D90: wait up to 20 s for the add-on to report the newly opened app window on the first open. */
export const APP_ATTACH_WAIT_MS = 20_000;
const APP_ATTACH_POLL_MS = 400;

export interface OpenBrowserAppInput {
  /** Starts the line as given (the desktop helper) and answers what a desktop app answers. Failures propagate (the app did not open). */
  start: () => Promise<Record<string, unknown>>;
  appId: string | null;
  /** D72: the app's start address, when known (a second way to tell its window). */
  startUrl?: string | null;
  /** D72: lets go of a pane that was attached to the wrong window (the browser detaches the tab, the pane is dropped). */
  detach?: (paneId: string) => Promise<unknown>;
  paired: () => boolean | Promise<boolean>;
  /** null: this machine has no browser extension service. */
  attach: AttachApp | null;
  machine: string;
  by?: string;
  /** test hook: the clock, pause, poll interval, attach cap, and the whole attempt's cut-off */
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
  attachWaitMs?: number;
  totalMs?: number;
}

/** D90 review: the add-on is told the time left; if it overruns that by more than this, the attempt is cut off here. */
const ATTACH_GRACE_MS = 250;

/** Settles with `p`, or rejects (no error code) when `ms` pass first. The timer is cleared once `p` settles. */
function withinMs<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cut = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("the add-on did not answer in time")), ms);
  });
  return Promise.race([p, cut]).finally(() => clearTimeout(timer));
}

export async function openBrowserApp(i: OpenBrowserAppInput): Promise<Record<string, unknown>> {
  const now = i.now ?? Date.now;
  const sleep = i.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pollMs = Math.max(1, i.pollMs ?? APP_ATTACH_POLL_MS);
  const attachCap = i.attachWaitMs ?? APP_ATTACH_WAIT_MS;
  const since = now();
  const started = await i.start();
  const paired = await Promise.resolve(i.paired()).catch(() => false);
  if (!paired || !i.attach) return { ...started, note: appNotReachableNotSetUp(i.machine) };
  const deadline = Math.min(since + (i.totalMs ?? AUTO_OPEN_TAB_TOTAL_MS), now() + attachCap);
  while (true) {
    // D90 review: each attempt gets only the time that is left (no floor, no "full wait when nothing is left"); none starts after the limit.
    const remaining = deadline - now();
    if (remaining <= 0) return { ...started, note: appWindowNotIdentified(i.machine) };
    const waitMs = Math.max(1, Math.min(AUTO_OPEN_TAB_WAIT_MS, Math.floor(remaining)));
    try {
      const tab = await withinMs(
        i.attach({ since, ...(i.appId ? { appId: i.appId } : {}), ...(i.startUrl ? { startUrl: i.startUrl } : {}), waitMs }),
        waitMs + ATTACH_GRACE_MS,
      );
      // D72: the add-on answered with a window; if it is another app's (the newest one, say), attach nothing and say so plainly
      if (appWindowMatches(tab, { startUrl: i.startUrl ?? null }) === "mismatch") {
        try {
          await i.detach?.(tab.pane_id);
        } catch {
          /* best effort */
        }
        return { ...started, note: appWindowNotIdentified(i.machine) };
      }
      return {
        pane_id: tab.pane_id,
        ...(tab.url ? { url: tab.url } : {}),
        ...(tab.title ? { title: tab.title } : {}),
        source: tab.source || "browser_ext",
        opened_in: "real_browser",
        ...(i.by ? { opened_by: i.by } : tab.opened_by ? { opened_by: tab.opened_by } : {}),
      };
    } catch (err) {
      // D90: the add-on may not see/report the newly opened app window on the first check; keep trying up to 20 s
      if ((err as { code?: unknown } | null)?.code === "E_NOT_FOUND") {
        const leftNow = deadline - now();
        if (leftNow > 0) {
          await sleep(Math.min(pollMs, leftNow));
          continue;
        }
        return { ...started, note: appWindowNotIdentified(i.machine) };
      }
      return { ...started, note: appNotReachableNoAnswer(i.machine) };
    }
  }
}
