// Start a desktop app by its name (Cheng 30 Nov: "how do you open notepad in effibit01 using trellis where open
// apps only accept web addresses"). The app is started by the user-session helper (helper/uia-helper.ps1, `launch`), never by
// aux itself: aux runs as SYSTEM in session 0, whose desktop is empty, so only a process the helper starts shows on the
// owner's screen. This file decides WHAT may be started from a plain name; the helper does the starting and finds the window.
//
// Rules: a plain name only (no path, no quotes); a few built-ins by file name; otherwise an installed app
// from the Start menu list (exact name, else one unique "starts with", else one unique "contains"); shells and system tools
// are always refused; never an argument list, never run-as-administrator (the helper's own rules too).
//
// v1.4.0 cu29 (docs/v1.4.0/cu0-computer-use-design.md section 13 row cu29; why: docs/v1.4.0/cu28-open-app-names-diagnose.md
// B1-B4 and its "Live checklist"): an unquoted full path with spaces that ends in .exe is one program; a name the Start menu
// names do not fit is looked for as a program file (blender.exe, blender-launcher, excel.exe); a list entry whose AppID is a
// full program path (the helper reads those from the Start menu shortcut files and App Paths, so the list is right even when
// Windows' own list is stale) is started as that program; a full path to a built-in (a Store app's stub, calc.exe) tells the
// helper the built-in's window title.

import { UiaError, type UiaLaunchRequest, type UiaLayer, type UiaStartApp, type UiaWindow } from "./types.ts";

// Long enough for Open app on the overlord and minion pages.
export const MAX_APP_NAME = 300;
/** Letters, digits, spaces and . - _ + & only: no slash, backslash, colon or quote. */
const PLAIN_NAME = /^[\p{L}\p{N} .\-_+&]+$/u;

/** Built-ins, by the name the owner says: the exe in the Windows folder, and the title its window shows. */
const BUILTINS: Record<string, { exe: string; label: string; title: string }> = {
  notepad: { exe: "notepad.exe", label: "Notepad", title: "Notepad" },
  calc: { exe: "calc.exe", label: "Calculator", title: "Calculator" },
  calculator: { exe: "calc.exe", label: "Calculator", title: "Calculator" },
  mspaint: { exe: "mspaint.exe", label: "Paint", title: "Paint" },
  paint: { exe: "mspaint.exe", label: "Paint", title: "Paint" },
  explorer: { exe: "explorer.exe", label: "File Explorer", title: "File Explorer" },
  "file explorer": { exe: "explorer.exe", label: "File Explorer", title: "File Explorer" },
  charmap: { exe: "charmap.exe", label: "Character Map", title: "Character Map" },
  snippingtool: { exe: "SnippingTool.exe", label: "Snipping Tool", title: "Snipping Tool" },
};

/** Shells and system tools: always refused, by file name or by the name the Start menu shows. */
const REFUSED = new Set([
  "cmd", "powershell", "pwsh", "wt", "windows terminal", "terminal", "wscript", "cscript", "mshta", "regedit", "reg", "rundll32", "msiexec", "mmc", "taskmgr", "control",
  "command prompt", "windows powershell", "powershell ise", "windows powershell ise", "task manager", "registry editor", "control panel",
]);
const REFUSED_EXT = [".bat", ".cmd", ".ps1", ".vbs", ".js", ".msi"];

/** A name as compared: trimmed, lower case, spaces collapsed, a trailing .exe dropped. */
const norm = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/\.exe$/, "");

const refusedText = (name: string): string => `Kheira does not start ${name}: shells and system tools are not allowed`;
const isRefused = (n: string): boolean => REFUSED.has(n) || REFUSED_EXT.some((e) => n.endsWith(e));

/** A program file name: the part after the last backslash or slash. */
const leafOf = (p: string): string => p.slice(Math.max(p.lastIndexOf("\\"), p.lastIndexOf("/")) + 1);

/** The file name an AppID points at (the part after the last backslash, or after the last slash), without .exe. */
function appIdLeaf(appId: string): string {
  return norm(leafOf(appId));
}

/** What the helper is sent: a built-in file name or an AppID as before, or `exe` = a full program path with `args`. */
export type DesktopLaunchRequest = UiaLaunchRequest & { args?: string[] };

/** A full path, `C:\dir\app.exe` (a drive letter, or a \\server\share path). */
const ABS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/ ]+[\\/][^\\/ ]+[\\/])/;
const BAD_PATH_CHARS = /[<>|*?"\u0000-\u001f]/;

export interface DesktopLaunchTarget {
  /** What the owner is told was started. */
  label: string;
  /** A full program path (a command line), and its arguments. */
  path?: string;
  args?: string[];
  /** A built-in, by bare file name. */
  exe?: string;
  /** An installed app, by Start menu AppID. */
  appId?: string;
  /** The window title to look for. */
  title: string;
}
export type ResolveDesktopApp = { ok: true; target: DesktopLaunchTarget } | { ok: false; message: string };

type Classified = { kind: "error"; message: string } | { kind: "builtin"; target: DesktopLaunchTarget } | { kind: "search"; name: string };

/** Splits a command line by the Windows rules: double quotes group, backslashes before a quote count in pairs, the rest splits on spaces. */
function splitCommandLine(line: string): string[] | undefined {
  const out: string[] = [];
  let cur = "";
  let started = false;
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === "\\") {
      let n = 0;
      while (line[i] === "\\") (n++, i++);
      if (line[i] === '"') {
        cur += "\\".repeat(Math.floor(n / 2));
        if (n % 2) cur += '"';
        else quoted = !quoted;
        started = true;
      } else {
        cur += "\\".repeat(n);
        started = true;
        i--;
      }
    } else if (ch === '"') {
      quoted = !quoted;
      started = true;
    } else if (/\s/.test(ch) && !quoted) {
      if (started) out.push(cur);
      cur = "";
      started = false;
    } else {
      cur += ch;
      started = true;
    }
  }
  if (quoted) return undefined;
  if (started) out.push(cur);
  return out;
}

/** A command line is a quoted path, or a drive-letter / share path. Anything else is a plain name. */
const isCommandLine = (s: string): boolean => s.startsWith('"') || ABS_PATH.test(s);

function classifyCommandLine(line: string): Classified {
  let parts = splitCommandLine(line);
  // cu29 (cu28 V4): a path copied from File Explorer, unquoted, with spaces, ends in .exe: it is ONE program, not a program
  // "C:\Program" with arguments. Only when the split's first piece is no .exe, so `C:\Tools\app.exe other.exe` keeps its argument.
  if (!line.startsWith('"') && /\.exe$/i.test(line) && parts && !/\.exe$/i.test(parts[0] ?? "")) parts = [line];
  const path = parts?.[0] ?? "";
  if (!parts || !path) return { kind: "error", message: "That command line has a quote that is never closed." };
  if (!ABS_PATH.test(path) || BAD_PATH_CHARS.test(path) || path.split(/[\\/]/).includes("..")) {
    return { kind: "error", message: "A program to start needs its full path, for example C:\\Program Files\\App\\app.exe (no relative path)." };
  }
  const leaf = leafOf(path);
  if (isRefused(norm(leaf))) return { kind: "error", message: refusedText(leaf) };
  if (!/\.exe$/i.test(leaf)) return { kind: "error", message: "A program to start must be a .exe file." };
  // cu29 (cu28 V9): a built-in's own file (calc.exe is a stub that hands over to the Store app, whose window another program
  // shows) is found by the built-in's window title, as when the owner types its name
  const builtin = Object.values(BUILTINS).find((b) => b.exe.toLowerCase() === leaf.toLowerCase());
  return { kind: "builtin", target: { label: leaf.replace(/\.exe$/i, ""), path, args: parts.slice(1), title: builtin?.title ?? "" } };
}

function classify(raw: string): Classified {
  const name = String(raw ?? "").trim();
  if (!name) return { kind: "error", message: "Say which app to start, for example notepad." };
  if (name.length > MAX_APP_NAME) return { kind: "error", message: `An app name is at most ${MAX_APP_NAME} characters.` };
  if (isCommandLine(name)) return classifyCommandLine(name);
  return classifyName(name.replace(/\s+/g, " "));
}

function classifyName(name: string): Classified {
  if (!PLAIN_NAME.test(name)) return { kind: "error", message: "An app name is plain words only: letters, digits, spaces and . - _ + & (no folder, colon or quote)." };
  const n = norm(name);
  if (isRefused(n)) return { kind: "error", message: refusedText(name) };
  const b = BUILTINS[n];
  if (b) return { kind: "builtin", target: { label: b.label, exe: b.exe, title: b.title } };
  return { kind: "search", name };
}

const lev = (a: string, b: string): number => {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)] as number[]);
  for (let j = 1; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i]![j] = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length]![b.length]!;
};

const names = (xs: readonly UiaStartApp[]): string => [...new Set(xs.map((x) => x.name))].slice(0, 5).join(", ");

function closest(want: string, apps: readonly UiaStartApp[]): UiaStartApp[] {
  const w = want.toLowerCase();
  const words = w.split(/[\s.\-_+&]+/).filter((t) => t.length >= 2);
  const score = (a: UiaStartApp): [number, number] => {
    const n = a.name.toLowerCase();
    const shared = words.filter((t) => n.includes(t)).length;
    return [-shared, lev(w, n.slice(0, Math.max(w.length, 1)))];
  };
  return apps
    .map((a) => ({ a, s: score(a) }))
    .sort((x, y) => x.s[0] - y.s[0] || x.s[1] - y.s[1] || x.a.name.localeCompare(y.a.name))
    .map((x) => x.a);
}

/** cu29: the program file a list entry starts, lower case (`blender-launcher.exe`); "" for a Store app or another id. */
const programOf = (a: UiaStartApp): string => (/\.exe$/i.test(a.appId) ? leafOf(a.appId).toLowerCase() : "");
/** cu29: an App Paths entry, named by its exe file (`excel.exe`): found by its program file only, never by plain words. */
const exeNamed = (a: UiaStartApp): boolean => /\.exe$/i.test(a.name);

function search(name: string, all: readonly UiaStartApp[]): ResolveDesktopApp {
  // one entry per AppID
  const seen = new Set<string>();
  const apps = all.filter((a) => a.name && a.appId && !seen.has(a.appId) && (seen.add(a.appId), true));
  const named = apps.filter((a) => !exeNamed(a));
  const want = name.toLowerCase();
  // cu29 (cu28 V10): then the program files, by the exe name typed with or without .exe; a typed .exe also fits a program whose
  // file starts with that name and a separator (blender.exe -> blender-launcher.exe; word.exe is not wordpad.exe)
  const exe = want.endsWith(".exe") ? want : `${want}.exe`;
  const base = exe.slice(0, -4);
  const tiers: UiaStartApp[][] = [
    named.filter((a) => a.name.toLowerCase() === want),
    named.filter((a) => a.name.toLowerCase().startsWith(want)),
    named.filter((a) => a.name.toLowerCase().includes(want)),
    apps.filter((a) => programOf(a) === exe),
    want.endsWith(".exe") ? apps.filter((a) => programOf(a).startsWith(base) && /^[-_. ]/.test(programOf(a).slice(base.length))) : [],
  ];
  let hits = tiers.find((t) => t.length > 0);
  if (!hits) {
    const near = names(closest(want, named));
    return { ok: false, message: near ? `Kheira found no app called ${name}. Closest in the Start menu: ${near}.` : `Kheira found no app called ${name} (the Start menu list is empty).` };
  }
  // the same program file under a Start menu name and an App Paths name is one app: the Start menu entry is kept
  if (hits.length > 1 && hits.some((a) => !exeNamed(a))) hits = hits.filter((a) => !exeNamed(a));
  if (hits.length > 1) return { ok: false, message: `More than one app fits ${name}: ${names(hits)}. Say which one.` };
  const app = hits[0]!;
  if (isRefused(norm(app.name)) || isRefused(appIdLeaf(app.appId))) return { ok: false, message: refusedText(app.name) };
  // cu29: an entry the helper read from a shortcut file or App Paths is a full program path: started as that program, so
  // Windows' own (maybe stale) list is never asked
  if (ABS_PATH.test(app.appId)) {
    const label = app.name.replace(/\.exe$/i, "");
    return { ok: true, target: { label, path: app.appId, args: [], title: exeNamed(app) ? "" : app.name } };
  }
  return { ok: true, target: { label: app.name, appId: app.appId, title: app.name } };
}

/** What a plain name means: a built-in, a Start menu app, or the reason it cannot be started. Pure. */
export function resolveDesktopApp(name: string, apps: readonly UiaStartApp[]): ResolveDesktopApp {
  const c = classify(name);
  if (c.kind === "error") return { ok: false, message: c.message };
  if (c.kind === "builtin") return { ok: true, target: c.target };
  return search(c.name, apps);
}

/** The request the helper takes for a resolved target. */
export function launchRequest(t: DesktopLaunchTarget): DesktopLaunchRequest {
  if (t.path) return { exe: t.path, args: t.args ?? [], ...(t.title ? { title: t.title } : {}) };
  return { ...(t.exe ? { exe: t.exe } : { appId: t.appId! }), title: t.title };
}

/** The longest total of extra arguments (a browser's start address); a command line itself stays within MAX_APP_NAME. */
const MAX_EXTRA_ARGS_CHARS = 8000;

/**
 * Extra arguments (the address a browser starts on) go only to a program line (a full .exe path): a plain name or a Start
 * menu app is started as it is. Arguments carry no control characters and are at most MAX_EXTRA_ARGS_CHARS in all.
 */
function checkExtraArgs(c: Classified, args: string[] | undefined): string[] {
  if (!args || args.length === 0) return [];
  if (c.kind !== "builtin" || !c.target.path) throw new UiaError("uia_not_supported", "Kheira can pass extra arguments only to a program started by its full path.");
  const list = args.map(String);
  if (list.some((a) => /[\u0000-\u001f]/.test(a))) throw new UiaError("uia_failed", "A program argument cannot contain a control character.");
  if (list.reduce((n, a) => n + a.length, 0) > MAX_EXTRA_ARGS_CHARS) throw new UiaError("uia_failed", `The program arguments are at most ${MAX_EXTRA_ARGS_CHARS} characters in all.`);
  return list;
}

/**
 * Starts the app in the owner's session and returns its new window. Throws a UiaError: `uia_not_supported` for a refused name
 * or a helper that cannot start apps, `uia_failed` for a name that matches none or several, `uia_no_window` when it started but
 * no window showed within the helper's wait.
 */
export async function launchDesktopApp(layer: UiaLayer, name: string, opts: { args?: string[] } = {}): Promise<{ app: string; window: UiaWindow }> {
  const c = classify(name);
  if (c.kind === "error") throw new UiaError(/shells and system tools/.test(c.message) ? "uia_not_supported" : "uia_failed", c.message);
  const extra = checkExtraArgs(c, opts.args);
  if (!layer.launch) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot start apps (it needs the newer helper)");
  let r: ResolveDesktopApp;
  if (c.kind === "builtin") r = { ok: true, target: c.target };
  else {
    if (!layer.apps) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot start apps (it needs the newer helper)");
    r = search(c.name, await layer.apps());
  }
  if (!r.ok) throw new UiaError(/shells and system tools/.test(r.message) ? "uia_not_supported" : "uia_failed", r.message);
  const target = extra.length && r.target.path ? { ...r.target, args: [...(r.target.args ?? []), ...extra] } : r.target;
  const window = await layer.launch(launchRequest(target));
  return { app: r.target.label, window };
}
