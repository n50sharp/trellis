// Open app opens in the owner's real browser (the add-on) when it can, as the agent's pane_open does; else in Kheira's own.
// This file holds the parts the overlord (service.ts) and the minion (minion.ts) share.

export type OpenedIn = "real_browser" | "trellis_browser";
export type BrowserMode = "real" | "own" | "auto";

/** true -> the real browser or an error, false -> Kheira's own browser, nothing said -> auto (tryRealTab). */
export function browserMode(v: unknown): BrowserMode {
  return v === true ? "real" : v === false ? "own" : "auto";
}

export const notSetUpNote = (machine: string): string => `The Kheira browser add-on is not set up on ${machine}, so this opened in Kheira's own browser.`;
export const noAnswerNote = (machine: string): string => `The Kheira browser add-on did not answer on ${machine}, so this opened in Kheira's own browser.`;

const BROWSER_PROGRAMS = new Set(["msedge", "msedge_proxy", "chrome", "chrome_proxy", "brave", "firefox"]);

/** Splits the rest of a command line into arguments, keeping quoted parts together (quotes dropped). */
function splitArgs(s: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = "";
  let any = false;
  for (const ch of s) {
    if (q) {
      if (ch === q) q = "";
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      q = ch;
      any = true;
    } else if (/\s/.test(ch)) {
      if (cur !== "" || any) out.push(cur);
      cur = "";
      any = false;
    } else cur += ch;
  }
  if (cur !== "" || any) out.push(cur);
  return out;
}

/** The program part of a line (quoted, or up to the first .exe, or the first word) and what follows it. */
function splitProgram(line: string): { program: string; rest: string } {
  const t = line.trim();
  const quoted = /^(["'])(.*?)\1\s*(.*)$/s.exec(t);
  if (quoted) return { program: quoted[2]!, rest: quoted[3]! };
  const exe = /^(.*?\.exe)(?=\s|$)\s*(.*)$/is.exec(t);
  if (exe) return { program: exe[1]!, rest: exe[2]! };
  const word = /^(\S+)\s*(.*)$/s.exec(t);
  return { program: word?.[1] ?? "", rest: word?.[2] ?? "" };
}

/**
 * When `line` starts a known browser (msedge, chrome, brave, firefox, by file name, any path) and carries exactly one
 * http(s) address (--app=URL or a bare URL argument), returns that address; else null (the line starts as a program, as
 * before). Local files (.html) and other programs give null.
 */
export function browserLineUrl(line: unknown): string | null {
  if (typeof line !== "string" || line.trim() === "") return null;
  const { program, rest } = splitProgram(line);
  const file = program.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "");
  if (!BROWSER_PROGRAMS.has(file)) return null;
  const urls = new Set<string>();
  for (const a of splitArgs(rest)) {
    const v = a.replace(/^--?app=/i, "");
    if (/^https?:\/\//i.test(v)) urls.add(v);
  }
  return urls.size === 1 ? [...urls][0]! : null;
}

/** What a browser line carries: its web address (or null) and the installed-app id of --app-id=<id> (or null). */
export interface BrowserAppLine {
  url: string | null;
  appId: string | null;
}

/**
 * A line that starts a known browser (msedge, chrome, brave, firefox) with --app-id=<id>, --app=URL or a web address is a
 * BROWSER APP: on a minion it always opens in the real browser with the add-on attached, whatever the real-browser box says.
 * An installed Edge/Chrome app starts as `msedge.exe --profile-directory=Default --app-id=<id>` and carries no address (url null).
 * Returns null for anything else (a program, a local file, a browser with nothing to open).
 */
export function browserAppLine(line: unknown): BrowserAppLine | null {
  if (typeof line !== "string" || line.trim() === "") return null;
  const { program, rest } = splitProgram(line);
  const file = program.split(/[\\/]/).pop()!.toLowerCase().replace(/\.exe$/, "");
  if (!BROWSER_PROGRAMS.has(file)) return null;
  let appId: string | null = null;
  const urls = new Set<string>();
  for (const a of splitArgs(rest)) {
    const id = /^--?app-id=(.+)$/i.exec(a);
    if (id) appId ??= id[1]!;
    const v = a.replace(/^--?app=/i, "");
    if (/^https?:\/\//i.test(v)) urls.add(v);
  }
  const url = urls.size === 1 ? [...urls][0]! : null;
  return appId === null && url === null ? null : { url, appId };
}

/** The Open app box says this for a browser app on a minion. */
export const BROWSER_APP_NOTE = "Opens in your browser with the add-on";

/** The app opened as a plain window because the add-on is not paired on that machine. */
export const appNotReachableNotSetUp = (machine: string): string =>
  `This app opened on ${machine}, but Kheira cannot reach it until the Kheira browser add-on is set up there.`;
/** The add-on is paired but did not connect or find the app window in time. */
export const appNotReachableNoAnswer = (machine: string): string =>
  `This app opened on ${machine}, but the Kheira browser add-on did not answer in time, so Kheira cannot reach it until the add-on is connected there.`;

/** No app window could be told to be the started app's (or the one that came back was another app's); nothing stays attached. */
export const appWindowNotIdentified = (machine: string): string =>
  `This app opened on ${machine}, but Kheira could not tell which window is this app's, so it did not connect to any window.`;

/** The address the node hands the add-on to mean "attach the app window opened just now" (the add-on has its own copy of this name). */
export const APP_WINDOW_HOST = "kheira-app-window.invalid";
export function appWindowMarker(since: number, appId?: string | null, startUrl?: string | null): string {
  return `https://${APP_WINDOW_HOST}/attach?since=${Math.max(0, Math.floor(since))}${appId ? `&app=${encodeURIComponent(appId)}` : ""}${startUrl ? `&start=${encodeURIComponent(startUrl)}` : ""}`;
}

/**
 * How long auto waits for the add-on. The overlord gives up on a minion's open-app answer after 30 s (openAppTimeoutMs),
 * so the minion must give up first (browser start included) and answer with Kheira's own browser instead of a 504.
 * real_browser true (the owner insisted) keeps the full wait.
 */
export const AUTO_OPEN_TAB_WAIT_MS = 15_000;
/** ...and the whole attempt (starting the browser plus the wait) is cut off here, still inside the overlord's 30 s. */
export const AUTO_OPEN_TAB_TOTAL_MS = 25_000;

/** true / false: this machine's add-on is / is not paired. null: no browser extension service here, so nothing to say about an add-on. */
export async function addOnPaired(isPaired?: () => boolean | null | Promise<boolean | null>): Promise<boolean | null> {
  if (isPaired) return isPaired();
  const ext = await import("../../../aux-node/src/browser_ext.ts").then((m) => m.nodeBrowserExt()).catch(() => null);
  return ext ? ext.paired() : null;
}

/**
 * Nothing said about the browser: the real tab when the add-on is paired and answers (`opened`), else nothing and the note
 * that says why Kheira's own browser is used. A bad address is still an error.
 */
export async function tryRealTab<T>(o: { paired: boolean | null; machine: string; open: (opts: { waitMs: number }) => Promise<T>; totalMs?: number }): Promise<{ opened?: T; note?: string }> {
  if (o.paired !== true) return o.paired === false ? { note: notSetUpNote(o.machine) } : {};
  let cut: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, no) => { cut = setTimeout(() => no(new Error("the browser add-on did not answer in time")), o.totalMs ?? AUTO_OPEN_TAB_TOTAL_MS); });
  try {
    return { opened: await Promise.race([o.open({ waitMs: AUTO_OPEN_TAB_WAIT_MS }), late]) };
  } catch (err) {
    if ((err as { code?: unknown } | null)?.code === "E_BAD_REQUEST") throw err;
    return { note: noAnswerNote(o.machine) };
  } finally {
    clearTimeout(cut);
  }
}
