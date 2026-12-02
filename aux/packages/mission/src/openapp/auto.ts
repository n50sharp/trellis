// R101a (D62, v0.11.5): Open app sends anything a browser can open to the owner's real browser through the Trellis add-on
// by itself. real_browser is three-way: true = real browser, false = Trellis's own browser (the owner unticked it),
// absent = auto (real browser when this machine's add-on was paired, else Trellis's own browser with a plain note).
// This file holds the parts the overlord (service.ts) and the minion (minion.ts) share.

export type OpenedIn = "real_browser" | "trellis_browser";
export type BrowserMode = "real" | "own" | "auto";

/** true -> real browser, false -> Trellis's own browser, anything else (absent) -> auto. */
export function browserMode(v: unknown): BrowserMode {
  return v === true ? "real" : v === false ? "own" : "auto";
}

export const notSetUpNote = (machine: string): string => `The Trellis browser add-on is not set up on ${machine}, so this opened in Trellis's own browser.`;
export const noAnswerNote = (machine: string): string => `The Trellis browser add-on did not answer on ${machine}, so this opened in Trellis's own browser.`;

const BROWSER_PROGRAMS = new Set(["msedge", "chrome", "brave", "firefox"]);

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
 * R101a: when `line` starts a known browser (msedge, chrome, brave, firefox, by file name, any path) and carries exactly one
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

/**
 * R101a rework: how long a minion waits for its add-on in auto mode. The overlord gives up on a minion's open-app answer after
 * 30 s (openAppTimeoutMs), so the minion must give up first (browser start included) and answer with the Trellis-browser
 * fallback and its note instead of a 504. Real browser true (the owner insisted) keeps the full wait.
 */
export const AUTO_OPEN_TAB_WAIT_MS = 15_000;
/** ...and the whole attempt (starting the browser plus the wait) is cut off here, still inside the overlord's 30 s. */
export const AUTO_OPEN_TAB_TOTAL_MS = 25_000;
