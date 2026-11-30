// Electron-as-CDP launch path (R75-8; spike section 6). An unpackaged Electron app started by Trellis with
// --remote-debugging-pipe is a CDP pane: the whole web ladder (snapshot, learn, in-page ops) works on it. Measured on
// effibit01: Obsidian, VS Code and Antigravity pass, Discord passes slowly (about 11 s); packaged (MSIX) apps and WebView2
// hosts (Claude Desktop, Outlook, Teams, WhatsApp) cannot be launched this way and go to UI Automation instead.
//
//  * a pipe, not a port: nothing on the machine but the parent can reach a pipe (a port is open to any local process);
//  * a throw-away --user-data-dir by default, so the owner's profile is never opened and Electron's single-instance lock
//    does not hand the launch to the running copy; the app starts signed out;
//  * to learn flows behind a login the owner's real profile is needed, and then the app must not already be running (a second
//    process hands off to the first and exits, taking the flags with it): the owner is asked to close it first;
//  * only the process tree this module started is ever killed.
// Everything touching the machine (spawn, temp dirs, kill) is injected, so the tests run with a fake child.

import path from "node:path";
import type { Readable, Writable } from "node:stream";

export const ELECTRON_START_TIMEOUT_MS = 30_000;

export type ElectronFallback = { ok: false; reason: string; fallback: "uia" } | { ok: false; reason: string; fallback: "close_app" };

export interface ElectronPlanInput {
  exe: string;
  args?: string[];
  /** "throwaway" (default): a fresh profile, signed out. "owner": the app's own profile, which needs the app closed. */
  profile?: "throwaway" | "owner";
  /** The owner's profile directory (profile "owner"). */
  ownerUserDataDir?: string;
  /** A fresh temp directory (profile "throwaway"). */
  tempUserDataDir?: string;
  /** The app is running now (profile "owner"). */
  running?: boolean;
}
export type ElectronPlan = { ok: true; exe: string; argv: string[]; userDataDir: string } | ElectronFallback;

/** Where Windows keeps packaged (MSIX) apps; their exe cannot be started with extra handles or arguments directly. */
const PACKAGED = /[\\/]WindowsApps[\\/]/i;
/** Hosts that do not take a debugging flag from outside (Outlook (new) showed the env var arrive but not the flag). */
const WEBVIEW_HOSTS = /^(?:olk|ms-teams|msteams|teams|whatsapp|msedgewebview2)(?:\.exe)?$/i;

export function planElectronLaunch(i: ElectronPlanInput): ElectronPlan {
  const base = path.win32.basename(i.exe.replace(/\//g, "\\"));
  if (PACKAGED.test(i.exe)) return { ok: false, fallback: "uia", reason: `${base} is a packaged (MSIX) app: it cannot be started with a debugging pipe. Trellis uses UI Automation for it` };
  if (WEBVIEW_HOSTS.test(base)) return { ok: false, fallback: "uia", reason: `${base} is a WebView2 app: the debugging flag does not reach it. Trellis uses UI Automation for it` };
  const profile = i.profile ?? "throwaway";
  let dir = i.tempUserDataDir ?? "";
  if (profile === "owner") {
    if (i.running) return { ok: false, fallback: "close_app", reason: `${base} is running. Close it first so it can start with the debugging pipe and your own profile (a second copy would just hand over to the first)` };
    if (!i.ownerUserDataDir) return { ok: false, fallback: "uia", reason: `no profile folder is known for ${base}` };
    dir = i.ownerUserDataDir;
  } else if (!dir) {
    return { ok: false, fallback: "uia", reason: "no temporary profile folder was given" };
  }
  const own = new Set(["--remote-debugging-pipe", "--remote-debugging-port", "--user-data-dir"]);
  const rest = (i.args ?? []).filter((a) => !own.has(a.split("=")[0]!));
  return { ok: true, exe: i.exe, userDataDir: dir, argv: [...rest, `--user-data-dir=${dir}`, "--remote-debugging-pipe"] };
}

// --- the CDP pipe: JSON messages, each ended by a NUL byte, on fd 3 (to the app) and fd 4 (from it) -----------------------

export type CdpSend = (method: string, params?: Record<string, unknown>) => Promise<unknown>;

export class CdpPipe {
  private seq = 0;
  private readonly pending = new Map<number, { resolve(v: unknown): void; reject(e: unknown): void; timer: NodeJS.Timeout }>();
  private buf = "";
  readonly events: { method: string; params?: Record<string, unknown>; sessionId?: string }[] = [];
  private closed = false;

  private readonly toApp: Writable;

  constructor(toApp: Writable, fromApp: Readable) {
    this.toApp = toApp;
    fromApp.setEncoding("utf8");
    fromApp.on("data", (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf("\0")) >= 0) {
        const msg = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        if (msg) this.message(msg);
      }
    });
    fromApp.on("close", () => this.fail("the app closed its debugging pipe"));
    fromApp.on("error", () => this.fail("the debugging pipe failed"));
  }

  private message(text: string): void {
    let m: { id?: number; result?: unknown; error?: { message?: string }; method?: string; params?: Record<string, unknown>; sessionId?: string };
    try {
      m = JSON.parse(text);
    } catch {
      return;
    }
    if (m.id !== undefined) {
      const p = this.pending.get(m.id);
      if (!p) return;
      this.pending.delete(m.id);
      clearTimeout(p.timer);
      if (m.error) p.reject(new Error(m.error.message ?? "CDP error"));
      else p.resolve(m.result ?? {});
    } else if (m.method) {
      this.events.push({ method: m.method, ...(m.params ? { params: m.params } : {}), ...(m.sessionId ? { sessionId: m.sessionId } : {}) });
      if (this.events.length > 500) this.events.shift();
    }
  }

  private fail(why: string): void {
    this.closed = true;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(new Error(why));
    }
    this.pending.clear();
  }

  send(method: string, params: Record<string, unknown> = {}, sessionId?: string, timeoutMs = ELECTRON_START_TIMEOUT_MS): Promise<unknown> {
    if (this.closed) return Promise.reject(new Error("the debugging pipe is closed"));
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`${method} did not answer within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      this.toApp.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
    });
  }
}

export interface ElectronChild {
  pid?: number;
  /** stdio[3] (we write) and stdio[4] (we read). */
  stdio: { 3: Writable; 4: Readable };
  once(ev: "exit", f: (code: number | null) => void): void;
}
export interface ElectronDeps {
  /** child_process.spawn with stdio ['ignore','ignore','ignore','pipe','pipe']. */
  spawn(exe: string, argv: string[]): ElectronChild;
  /** Kills the process tree this module started (taskkill /PID <pid> /T /F). Never anything else. */
  killTree(pid: number): Promise<void>;
}

export interface ElectronPane {
  pid?: number;
  version: string;
  /** Pane-style send for the first page target (what the op runner's `send` takes). */
  send: CdpSend;
  pipe: CdpPipe;
  stop(): Promise<void>;
}

/** Starts the app, waits for the pipe to answer, attaches to its first page. */
export async function launchElectronCdp(deps: ElectronDeps, plan: Extract<ElectronPlan, { ok: true }>, timeoutMs = ELECTRON_START_TIMEOUT_MS): Promise<ElectronPane> {
  const child = deps.spawn(plan.exe, plan.argv);
  let exited: number | null | undefined;
  child.once("exit", (c) => (exited = c));
  const pipe = new CdpPipe(child.stdio[3], child.stdio[4]);
  const stop = async () => {
    if (child.pid !== undefined) await deps.killTree(child.pid).catch(() => undefined);
  };
  try {
    const v = (await pipe.send("Browser.getVersion", {}, undefined, timeoutMs)) as { product?: string };
    // pages may come up a little after the browser answers (Discord, Antigravity): look for one for a few seconds
    const end = Date.now() + Math.min(timeoutMs, 15_000);
    let target: { targetId: string } | undefined;
    for (;;) {
      const r = (await pipe.send("Target.getTargets", {}, undefined, timeoutMs)) as { targetInfos?: { targetId: string; type: string }[] };
      target = r.targetInfos?.find((t) => t.type === "page");
      if (target || Date.now() > end) break;
      await new Promise((res) => setTimeout(res, 300));
    }
    if (!target) throw new Error("the app opened no page to attach to");
    const a = (await pipe.send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, undefined, timeoutMs)) as { sessionId: string };
    return { ...(child.pid !== undefined ? { pid: child.pid } : {}), version: v.product ?? "", pipe, stop, send: (method, params) => pipe.send(method, params ?? {}, a.sessionId, timeoutMs) };
  } catch (e) {
    await stop();
    const why = exited !== undefined ? `the app exited with code ${exited} before the pipe answered` : (e as Error).message;
    throw new Error(`could not drive ${path.win32.basename(plan.exe)} over a debugging pipe: ${why}. Trellis uses UI Automation for it`);
  }
}
