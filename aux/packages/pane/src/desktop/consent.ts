// v1.4.0 cu40 (Cheng 22 Dec 2026: "when i using there is no need to ask for permission"; it replaces design 6.2's per-app approval
// of cu8): what Kheira never touches on the Windows desktop, whoever asks. No act on the desktop asks the owner any more.
//  - Fixed refusals (design 6.3), windowRefusal(): shells and system tools (launch.ts's list), elevated apps, the secure desktop
//    (a UAC prompt), Kheira's own windows. No list of password managers or banks (11b Q4).
//  - App identity = the package's AUMID for a packaged app, else the full exe path. Never the name, the title or the icon. The
//    audit row carries it (cu11).
//  - fileConsentStore is the file behind the "Apps Kheira may use" list (aux-node desktop_apps_http.ts, cu8e). Nothing asks or
//    looks an app up there now, so the node does not offer the list (docs/v1.4.0/cu40/README.md).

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
  /** The app's display name, for the words of a refusal; it never identifies the app. */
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

const SHELL_REFUSED = (n: string): string => `Kheira does not use ${n}: shells and system tools are not allowed`;
const OWN_REFUSED = "this is one of Kheira's own windows (its pages and approvals); an agent never acts on them";
const SECURE_REFUSED = "a Windows administrator prompt (UAC) is on the screen; Kheira never touches it";

function appRefusal(win: UiaWindow, info: UiaAppInfo | undefined): string | undefined {
  const exe = info?.exePath?.trim().replace(/\//g, "\\");
  const names = [win.process, exe ? leafOf(exe) : "", info?.name ?? ""].map(clean).filter(Boolean);
  const shell = names.find(isShellOrSystemTool);
  if (shell) return SHELL_REFUSED(appIdentity(info, win)?.name ?? shell);
  if (names.some((n) => KHEIRA_PROCESSES.has(n.toLowerCase())) || KHEIRA_TITLE.test(win.title)) return OWN_REFUSED;
  return undefined;
}

export type RefusalCode = "app_refused" | "secure_desktop" | "uia_elevated";

/** Why Kheira never acts on this window, or undefined when it may. Checked before every act and learned op (driver.ts). */
export async function windowRefusal(layer: IdentifyingLayer, win: UiaWindow): Promise<{ code: RefusalCode; message: string } | undefined> {
  if ((await layer.isElevated?.(win).catch(() => undefined)) === true) return { code: "uia_elevated", message: `${win.process || win.className}: ${ELEVATED_REASON}` };
  if ((await layer.inputDesktop?.().catch(() => undefined))?.state === "secure_desktop") return { code: "secure_desktop", message: SECURE_REFUSED };
  const refused = appRefusal(win, await layer.appInfo?.(win).catch(() => undefined));
  return refused ? { code: "app_refused", message: refused } : undefined;
}

// --- the file of the allowed-apps list (cu8e) ----------------------------------------------------------------------------

/** One app the owner had chosen Always allow for (the row cu8e's page lists). */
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

const isRow = (x: unknown): x is AllowedApp => {
  const r = x as Record<string, unknown>;
  return typeof x === "object" && x !== null && typeof r.app_id === "string" && (r.kind === "aumid" || r.kind === "exe") && typeof r.name === "string" && typeof r.since === "string" && typeof r.by === "string" && r.app_id.startsWith(`${r.kind}:`);
};
const rowOf = (a: AllowedApp): AllowedApp => ({ app_id: a.app_id, name: a.name, kind: a.kind, since: a.since, by: a.by });

/**
 * The list, in `{v:1, apps:[...]}` at `file`, read on every call. A missing, unreadable or broken file lists nothing. Written
 * whole to a temp file, then renamed over it.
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
