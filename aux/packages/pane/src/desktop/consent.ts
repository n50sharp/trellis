// v1.4.0 cu8 (design 6.2 per-app approval, 6.3 what the agent can never do; 11b Cheng 20 Dec: Q4 no fixed ban list, Q8
// foreground offered, off by default, a second yes per mission per app; 13 cu8). DSH's consent model, ported:
//  - The first act of a mission on an app asks once, in the chat of the agent that acts (its mission's chat):
//    "Let Kheira use Notepad?" with Allow for this mission / Always allow / No.
//  - App identity = the package's AUMID for a packaged app, else the full exe path. Never the name, the title or the icon.
//  - "No" refuses only that request (nothing is kept). "Always" is stored in a small file (fileConsentStore) that lists and
//    forgets apps (Ask again, cu8e's page). Only id, name, kind, date and who: never typed text, never window content.
//  - Foreground (the window brought to the front, the real pointer) asks a second time, once per mission per app, and is
//    never covered by Always.
//  - Fixed refusals no approval opens: shells and system tools (launch.ts's list), elevated apps, the secure desktop (a UAC
//    prompt), Kheira's own windows. No list of password managers or banks (Q4).

import fs from "node:fs";
import path from "node:path";
import { resolveDesktopApp } from "./launch.ts";
import { ELEVATED_REASON, type UiaLayer, type UiaWindow } from "./types.ts";

/**
 * What the helper says about a window's program. NOT reported by the helper of cu6b: the newer helper adds `appInfo` to the
 * layer (types.ts / helper.ts are not this card's files). `aumid` must be the PROCESS's package identity
 * (GetApplicationUserModelId on the process), never a window property an unpackaged program can set to anything.
 */
export interface UiaAppInfo {
  aumid?: string;
  /** The full path of the process's program file (QueryFullProcessImageName). */
  exePath?: string;
  /** The app's display name, for the owner's card only; it never decides. */
  name?: string;
}
/** A UIA layer that may tell a window's program. */
export type IdentifyingLayer = Pick<UiaLayer, "isElevated" | "inputDesktop"> & { appInfo?(win: UiaWindow): Promise<UiaAppInfo | undefined> };

export type AppIdKind = "aumid" | "exe";
export interface AppIdentity {
  /** `aumid:<aumid>` or `exe:<full path>`, lower case (Windows compares both without case). */
  app_id: string;
  kind: AppIdKind;
  /** Plain name for the owner. */
  name: string;
}

/** A package AUMID: PackageFamilyName (Name_PublisherId, the id 13 base-32 characters) ! the app's id. */
const PACKAGE_AUMID = /^[A-Za-z0-9.\-]+_[a-z0-9]{13}![A-Za-z0-9.\-_]+$/i;
/** A full program path: a drive letter or a \\server\share, ending in .exe. */
const EXE_PATH = /^(?:[A-Za-z]:\\|\\\\[^\\]+\\[^\\]+\\)[^<>|*?"\u0000-\u001f]*\.exe$/i;
const clean = (s: string | undefined): string => (s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 80);
const leafOf = (p: string): string => p.slice(p.lastIndexOf("\\") + 1).replace(/\.exe$/i, "");

/** The identity of a window's program, or undefined when the helper did not tell it (a name alone is never one). */
export function appIdentity(info: UiaAppInfo | undefined, win: UiaWindow): AppIdentity | undefined {
  const aumid = info?.aumid?.trim();
  if (aumid && PACKAGE_AUMID.test(aumid)) return { app_id: `aumid:${aumid.toLowerCase()}`, kind: "aumid", name: clean(info?.name) || clean(win.process) || "this app" };
  const exe = info?.exePath?.trim().replace(/\//g, "\\");
  if (exe && EXE_PATH.test(exe) && !exe.split("\\").includes("..")) return { app_id: `exe:${exe.toLowerCase()}`, kind: "exe", name: clean(info?.name) || leafOf(exe) };
  return undefined;
}

// --- fixed refusals ------------------------------------------------------------------------------------------------------

/** A shell or system tool by launch.ts's own list (the one Open app refuses), by file name or Start menu name. */
export function isShellOrSystemTool(name: string): boolean {
  if (!name.trim()) return false;
  const r = resolveDesktopApp(name, []);
  return !r.ok && r.message.endsWith("shells and system tools are not allowed");
}

/** Kheira's own programs; and any window whose title starts with Kheira (its pages: "Kheira beta · Operation - Chrome"). */
const KHEIRA_PROCESSES: ReadonlySet<string> = new Set(["trellisd", "trellis-boot", "trellis-aux", "kheira"]);
const KHEIRA_TITLE = /^\s*kheira\b/i;

const SHELL_REFUSED = (n: string): string => `Kheira does not use ${n}: shells and system tools are not allowed, and no approval changes that`;
const OWN_REFUSED = "this is one of Kheira's own windows (its pages and approvals); an agent never acts on them, and no approval changes that";
const SECURE_REFUSED = "a Windows administrator prompt (UAC) is on the screen; Kheira never touches it, and no approval changes that";

function fixedRefusal(win: UiaWindow, info: UiaAppInfo | undefined, id: AppIdentity | undefined): string | undefined {
  const exe = info?.exePath?.trim().replace(/\//g, "\\");
  const names = [win.process, exe ? leafOf(exe) : "", info?.name ?? ""].map(clean).filter(Boolean);
  const shell = names.find(isShellOrSystemTool);
  if (shell) return SHELL_REFUSED(id?.name ?? shell);
  if (names.some((n) => KHEIRA_PROCESSES.has(n.toLowerCase())) || KHEIRA_TITLE.test(win.title)) return OWN_REFUSED;
  return undefined;
}

// --- the store of Always -------------------------------------------------------------------------------------------------

/** One app the owner chose Always allow for (the row cu8e's page lists). */
export interface AllowedApp {
  app_id: string;
  name: string;
  kind: AppIdKind;
  /** ISO time of the yes. */
  since: string;
  /** Where the yes was given: mission:<id>, or agent:<id> outside a mission. */
  by: string;
}
export interface ConsentStore {
  list(): AllowedApp[];
  has(app_id: string): boolean;
  /** Adds the app (an app already listed keeps its first row). */
  allow(app: AllowedApp): void;
  /** Ask again: removes the app; false when it was not listed. */
  forget(app_id: string): boolean;
}

/** The file name under the node's aux config dir. */
export const DESKTOP_APPS_FILE = "desktop-apps.json";

const isRow = (x: unknown): x is AllowedApp => {
  const r = x as Record<string, unknown>;
  return typeof x === "object" && x !== null && typeof r.app_id === "string" && (r.kind === "aumid" || r.kind === "exe") && typeof r.name === "string" && typeof r.since === "string" && typeof r.by === "string" && r.app_id.startsWith(`${r.kind}:`);
};
const rowOf = (a: AllowedApp): AllowedApp => ({ app_id: a.app_id, name: a.name, kind: a.kind, since: a.since, by: a.by });

function storeOver(load: () => AllowedApp[], save: (apps: AllowedApp[]) => void): ConsentStore {
  return {
    list: () => load().map(rowOf),
    has: (id) => load().some((a) => a.app_id === id),
    allow(app) {
      const apps = load();
      if (apps.some((a) => a.app_id === app.app_id)) return;
      save([...apps, rowOf(app)]);
    },
    forget(id) {
      const apps = load();
      const left = apps.filter((a) => a.app_id !== id);
      if (left.length === apps.length) return false;
      save(left);
      return true;
    },
  };
}

/**
 * Always, in `{v:1, apps:[...]}` at `file`, read on every call (the page may have forgotten one). A missing, unreadable or broken
 * file lists nothing: the app is asked about again (fail closed). Written whole to a temp file, then renamed over it.
 */
export function fileConsentStore(file: string): ConsentStore {
  const load = (): AllowedApp[] => {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8")) as { v?: unknown; apps?: unknown };
      return j?.v === 1 && Array.isArray(j.apps) ? j.apps.filter(isRow) : [];
    } catch {
      return [];
    }
  };
  const save = (apps: AllowedApp[]): void => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify({ v: 1, apps })}\n`, { mode: 0o600 });
    fs.renameSync(tmp, file);
  };
  return storeOver(load, save);
}

/** The same store in memory (tests; a node with no config dir keeps Always until it stops). */
export function memoryConsentStore(): ConsentStore {
  let apps: AllowedApp[] = [];
  return storeOver(() => apps, (a) => (apps = a));
}

// --- the ask -------------------------------------------------------------------------------------------------------------

export type ConsentChoice = "mission" | "always" | "no";

/** One question for the owner. */
export interface ConsentAsk {
  /** use: the first act of a mission on the app. foreground: the separate yes for the front and the real pointer. */
  kind: "use" | "foreground";
  /** The agent that acts: its chat (its mission's chat) shows the ask. */
  agentId: string;
  /** The mission, when the agent works in one. */
  missionId?: string;
  /** `desktop:<name>`, what the act's step names. */
  origin: string;
  app?: AppIdentity;
  /** The question in plain words: "Let Kheira use Notepad?" */
  question: string;
  /** The answers the card offers: Always only for use, and only when the program is known. */
  choices: ConsentChoice[];
}
export interface ConsentAnswer {
  choice: ConsentChoice;
  /** Why not, for the agent (a timeout, an expired ticket). */
  message?: string;
}

export interface DesktopConsentDeps {
  store: ConsentStore;
  /** Puts the question in the chat and waits for the owner. A throw is a no. */
  ask(q: ConsentAsk): Promise<ConsentAnswer>;
  /** The mission an agent works in (undefined: the Agent Chat it came from). */
  missionOf?(agentId: string): string | undefined;
  now?: () => number;
}

export type ConsentCode = "approval_denied" | "app_refused" | "secure_desktop" | "uia_elevated";
export type ConsentResult = { ok: true } | { ok: false; code: ConsentCode; message: string; rule: "app-consent" | "fixed-refusal" };

/**
 * The owner's yes per app, per mission. The yeses for this mission and for foreground are kept in memory for the node's life
 * (a mission's id is not reused); Always is in the store. A window whose program the helper cannot tell is known by its
 * process (pid) for this mission only: the yes covers that running copy, and Always is not offered for it.
 */
export class DesktopConsent {
  private readonly d: DesktopConsentDeps;
  private readonly used = new Map<string, Set<string>>();
  private readonly front = new Map<string, Set<string>>();
  constructor(d: DesktopConsentDeps) {
    this.d = d;
  }

  private static seen(m: Map<string, Set<string>>, scope: string): Set<string> {
    let s = m.get(scope);
    if (!s) m.set(scope, (s = new Set()));
    return s;
  }

  private async asked(q: ConsentAsk): Promise<ConsentAnswer> {
    try {
      return await this.d.ask(q);
    } catch (e) {
      return { choice: "no", message: `could not ask the owner (${(e as Error)?.message ?? String(e)})` };
    }
  }

  /** May the agent act on this window now? The fixed refusals first (no ask), then the app's yes, then the foreground yes. */
  async check(r: { agentId: string; layer: IdentifyingLayer; win: UiaWindow; foreground?: boolean }): Promise<ConsentResult> {
    const refuse = (code: ConsentCode, message: string): ConsentResult => ({ ok: false, code, message, rule: "fixed-refusal" });
    if ((await r.layer.isElevated?.(r.win).catch(() => undefined)) === true) return refuse("uia_elevated", `${r.win.process || r.win.className}: ${ELEVATED_REASON}`);
    if ((await r.layer.inputDesktop?.().catch(() => undefined))?.state === "secure_desktop") return refuse("secure_desktop", SECURE_REFUSED);
    const info = await r.layer.appInfo?.(r.win).catch(() => undefined);
    const app = appIdentity(info, r.win);
    const fixed = fixedRefusal(r.win, info, app);
    if (fixed) return refuse("app_refused", fixed);

    const missionId = this.d.missionOf?.(r.agentId);
    const scope = missionId ? `mission:${missionId}` : `agent:${r.agentId}`;
    const name = app?.name ?? (clean(r.win.process) || clean(r.win.className) || "this app");
    const key = app?.app_id ?? `pid:${r.win.pid}`;
    const unknown = app ? "" : " (Kheira cannot tell which program this is: a yes covers only this running copy.)";
    const base = { agentId: r.agentId, ...(missionId ? { missionId } : {}), origin: `desktop:${clean(r.win.process) || name}`, ...(app ? { app } : {}) };
    // a.message says why when it was no answer at all (a timeout, an expired ticket, the core unreachable)
    const denied = (what: string, a: ConsentAnswer): ConsentResult => ({ ok: false, code: "approval_denied", message: a.message ? `No yes from the owner for ${what}: ${a.message}` : `The owner said no to ${what}; this act was not done.`, rule: "app-consent" });

    const used = DesktopConsent.seen(this.used, scope);
    if (!used.has(key) && !(app && this.d.store.has(app.app_id))) {
      const a = await this.asked({ ...base, kind: "use", question: `Let Kheira use ${name}?${unknown}`, choices: app ? ["mission", "always", "no"] : ["mission", "no"] });
      if (a.choice !== "mission" && a.choice !== "always") return denied(`Kheira using ${name}`, a);
      if (a.choice === "always" && app) this.d.store.allow({ ...app, since: new Date((this.d.now ?? Date.now)()).toISOString(), by: scope });
      used.add(key);
    }
    if (!r.foreground) return { ok: true };
    const front = DesktopConsent.seen(this.front, scope);
    if (front.has(key)) return { ok: true };
    const f = await this.asked({ ...base, kind: "foreground", question: `Let Kheira bring ${name} to the front and use the real mouse and keyboard there?${unknown}`, choices: ["mission", "no"] });
    if (f.choice !== "mission" && f.choice !== "always") return denied(`Kheira bringing ${name} to the front`, f);
    front.add(key); // an "always" here is this mission only: foreground is never stored
    return { ok: true };
  }
}
