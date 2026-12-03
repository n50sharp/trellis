// R107 (Kheira v1.0.1): a browser app (an installed Edge/Chrome app: `msedge.exe --app-id=<id>`, no address) on a minion always
// opens in the real browser with the add-on attached, so Kheira can reach it. The line is started as given (a program window the
// desktop helper finds), then the add-on is asked to attach the tab of the app window that opened after the launch. If the add-on
// is not paired, does not connect in time or finds no such window, the app stays open and the answer's `note` says plainly that
// Kheira cannot reach it. Shared by the fleet minion (minion.ts) and the minion page (aux-node/minion_pages.ts).
import { AUTO_OPEN_TAB_TOTAL_MS, AUTO_OPEN_TAB_WAIT_MS, appNotReachableNoAnswer, appNotReachableNotSetUp } from "./auto.ts";

export interface AttachedApp {
  pane_id: string;
  url?: string;
  title?: string;
  source?: string;
  opened_by?: string;
}

/** Attaches the add-on to the app window opened since `since` (ms); rejects when it cannot. */
export type AttachApp = (o: { since: number; appId?: string; waitMs?: number }) => Promise<AttachedApp>;

export interface OpenBrowserAppInput {
  /** Starts the line as given (the desktop helper) and answers what a desktop app answers. Failures propagate (the app did not open). */
  start: () => Promise<Record<string, unknown>>;
  appId: string | null;
  paired: () => boolean | Promise<boolean>;
  /** null: this machine has no browser extension service. */
  attach: AttachApp | null;
  machine: string;
  by?: string;
  /** test hook: the clock and the whole attempt's cut-off */
  now?: () => number;
  totalMs?: number;
}

export async function openBrowserApp(i: OpenBrowserAppInput): Promise<Record<string, unknown>> {
  const now = i.now ?? Date.now;
  const since = now();
  const started = await i.start();
  const paired = await Promise.resolve(i.paired()).catch(() => false);
  if (!paired || !i.attach) return { ...started, note: appNotReachableNotSetUp(i.machine) };
  const left = (i.totalMs ?? AUTO_OPEN_TAB_TOTAL_MS) - (now() - since);
  const waitMs = Math.max(2_000, Math.min(AUTO_OPEN_TAB_WAIT_MS, left));
  try {
    const tab = await i.attach({ since, ...(i.appId ? { appId: i.appId } : {}), waitMs });
    return {
      pane_id: tab.pane_id,
      ...(tab.url ? { url: tab.url } : {}),
      ...(tab.title ? { title: tab.title } : {}),
      source: tab.source || "browser_ext",
      opened_in: "real_browser",
      ...(i.by ? { opened_by: i.by } : tab.opened_by ? { opened_by: tab.opened_by } : {}),
    };
  } catch {
    return { ...started, note: appNotReachableNoAnswer(i.machine) };
  }
}
