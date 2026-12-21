// The node's desktop: what aux-node needs to serve `desktop:<app>` ops and the desktop_snapshot /
// desktop_act tools from one place. The UIA layer is the user-session helper (helper.ts) started lazily on first use, so a
// node that never gets a desktop call never starts anything; on a node that is not Windows there is no desktop at all
// (`desktopSupported()`), and the agent is not offered the tools. docs/app-ops.md "Desktop apps".

import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopDriver, DesktopOpRunner, type DesktopOpRunnerDeps } from "./driver.ts";
import { UiaHelperHub, startHelper, type HelperExec, type StartedHelper } from "./helper.ts";
import { launchDesktopApp } from "./launch.ts";
import { UIA_SHOT_MAX_W, UiaError, type UiaCloseResult, type UiaLayer, type UiaShot, type UiaWindow } from "./types.ts";

/** Only a Windows node has a desktop to drive (UI Automation); a Linux or macOS node refuses cleanly. */
export function desktopSupported(platform: string = process.platform): boolean {
  return platform === "win32";
}

/** The Open app window as a pane of this node: what the pane list and the canvas show for it. */
export interface DesktopPaneRow {
  /** `desktop:<window handle>`, the id Open app answered. */
  pane_id: string;
  /** The window's title now (it follows the app: a document name changes it). */
  title: string;
  /** `desktop:<name>`, as the owner typed the app (a program path shows its file name). */
  app: string;
  source: "desktop";
  /** The window to give desktop_snapshot / desktop_act. */
  window_query: { name: string; process?: string };
  opened_at: string;
}

/** Why Kheira will not close a window it did not open (v1.4.0 cu25); the owner reads this, the code is E_NOT_ALLOWED. */
export const NOT_OPENED_BY_KHEIRA_MESSAGE = "Kheira did not open that window, so it will not close it. Close it on the machine.";

/** The pieces a node serves: the op runner (rung 0, `desktop:<app>` ops) and the snapshot/act driver (rungs 2 and 1). */
export interface NodeDesktop {
  runner: DesktopOpRunner;
  driver: DesktopDriver;
  /**
   * Starts a desktop app by plain name (notepad, calc, an installed program) in the signed-in user's session and returns
   * its new window, or, for an app that keeps one copy and was open already, the window it has (`reused`, v1.4.0 cu22: Kheira
   * did not open that window now). Absent on a node that is not Windows (desktopSupported() is false). Throws a UiaError with a plain message.
   */
  launch?(name: string, opts?: { args?: string[] }): Promise<{ app: string; window: UiaWindow & { reused?: boolean } }>;
  /**
   * v1.4.0 cu25: closes the window of pane `desktop:<handle>` through the helper's close verb and says what became of it
   * (`closed`, `already_closed`, or `asks_to_save`: the app asked a question, Kheira did not answer it and the window stays).
   * Only a window Open app started now: any other (the owner's own, or one launch() answered as `reused`) throws code
   * E_NOT_ALLOWED with NOT_OPENED_BY_KHEIRA_MESSAGE, and the helper is not asked. Absent on a node that is not Windows.
   */
  closeWindow?(paneId: string): Promise<UiaCloseResult>;
  /**
   * The windows Open app started and that are still open (one look at the desktop; a window the owner closed drops out here).
   * On a node with no desktop session the last known rows are kept (not seeing a window is not the same as it being gone).
   */
  panes(): Promise<DesktopPaneRow[]>;
  /** The same rows as of the last look, at once (a sync pane list needs this); a stale list starts a new look in the background. */
  known(): DesktopPaneRow[];
  /**
   * One JPEG of a window Open app started, as base64. Only those windows: never an arbitrary window of the owner. v1.4.0 cu9: while
   * the window's last act (the driver's) is recent it rides along, for the canvas overlay.
   */
  shot(paneId: string, opts?: { maxW?: number; quality?: number }): Promise<UiaShot & { act?: DesktopShotAct }>;
  /** Refreshes the node's learned ops (its skills folder), called before an op list or call. */
  refresh?(): Promise<void>;
  close(): Promise<void>;
}

export interface NodeDesktopOptions extends DesktopOpRunnerDeps {
  /** Default: process.platform. A node where desktopSupported(platform) is false gets no `launch`. */
  platform?: string;
  /** The clock for opened_at and for how old the known() rows may get (tests). */
  now?: () => number;
  refresh?: () => Promise<void>;
  close?: () => Promise<void>;
}

/**
 * v1.4.0 cu9 (docs/v1.4.0/cu0-computer-use-design.md section 3 "Agent overlay"): Kheira's last act on the window, as the canvas
 * draws it. Where it is as shares of the window (0..1 from the frame's top-left), so it fits any size of picture; absent when the
 * window's size could not be had. The window's size also sets the canvas's poll rate (4 a second under about 2 M pixels, cu1 E7).
 */
export interface DesktopShotAct {
  verb: string;
  /** The driver's plain words (`click on Button "Save" at 410,310`); typed text is never in them, only its length. */
  label: string;
  /** When it happened (the driver's time; it names the act). */
  at: string;
  /** How long ago, by this machine's clock: the canvas compares it with nothing on its own clock. */
  age_ms: number;
  x?: number;
  y?: number;
  box?: { x: number; y: number; w: number; h: number };
  win_w?: number;
  win_h?: number;
  /** The app as the owner opened it, for "Kheira is using Notepad". */
  app: string;
}

/** An act this recent rides on the window's picture (the canvas's "Kheira is acting" window, canvas-view.mjs ACTING_MS). */
export const ACT_RECENT_MS = 5_000;

const share = (v: number): number => Math.round(v * 10_000) / 10_000;
/** "desktop:notepad" -> "Notepad". */
const appWord = (app: string): string => {
  const n = app.replace(/^desktop:/, "");
  return n ? n[0]!.toUpperCase() + n.slice(1) : "this app";
};

/** One runner and one driver over the same layer, gate, approval and recorder. */
export function createNodeDesktop(o: NodeDesktopOptions): NodeDesktop {
  const { refresh, close, platform, now = Date.now, ...deps } = o;
  // The windows Open app started (pane id -> window and what the pane list says about it)
  // opener: false for a window launch() answered as reused that this node had no row for (it was open before Kheira): never closed by Kheira
  const opened = new Map<string, { window: UiaWindow; row: DesktopPaneRow; opener: boolean }>();
  let lastLook = 0;
  let looking: Promise<void> | undefined;
  const rows = (): DesktopPaneRow[] => [...opened.values()].map((e) => ({ ...e.row, window_query: { ...e.row.window_query } }));
  const look = (): Promise<void> => {
    if (!looking) {
      looking = (async () => {
        try {
          const layer = await deps.layer();
          if (!layer) return;
          const wins = await layer.windows();
          for (const [id, e] of opened) {
            const w = wins.find((x) => x.handle === e.window.handle && x.pid === e.window.pid);
            if (!w) opened.delete(id);
            else if (w.title && w.title !== e.row.title) e.row.title = w.title;
          }
        } catch {
          /* could not look: keep what is known */
        } finally {
          lastLook = now();
          looking = undefined;
        }
      })();
    }
    return looking;
  };
  const launch = desktopSupported(platform)
    ? async (name: string, opts?: { args?: string[] }) => {
        const layer = await deps.layer();
        if (!layer) throw new UiaError("uia_unavailable", "this node has no Windows desktop session to start an app in (the UI Automation helper is not running in the owner's session)");
        const r = await launchDesktopApp(layer, name, opts);
        // Keep the window as a pane. The query is the one Open app answers (a frame host's title finds the window, not its process).
        const typed = name.trim().toLowerCase();
        const w: UiaWindow & { reused?: boolean } = r.window;
        const title = w.title && w.title.trim() ? w.title : r.app;
        const frame = /^applicationframehost$/i.test(w.process);
        const pane_id = `desktop:${w.handle}`;
        opened.set(pane_id, {
          opener: !w.reused || (opened.get(pane_id)?.opener ?? false),
          window: { ...w },
          row: {
            pane_id,
            title,
            app: `desktop:${/[\\/:"]/.test(typed) ? r.app.toLowerCase() : typed}`,
            source: "desktop",
            window_query: { name: title, ...(w.process && !frame ? { process: w.process } : {}) },
            // cu22: a reused window that is a row already keeps the time it was first opened
            opened_at: (w.reused && opened.get(pane_id)?.row.opened_at) || new Date(now()).toISOString(),
          },
        });
        return r;
      }
    : undefined;
  const driver = new DesktopDriver(deps);
  // The window's size at its last act (pane id -> act time and size): one small UIA look per act, not one per picture
  const sizes = new Map<string, { at: string; w: number; h: number } | { at: string; w?: undefined; h?: undefined }>();
  const windowSize = async (paneId: string, layer: UiaLayer, w: UiaWindow, at: string, shot: UiaShot, maxW: number): Promise<{ w?: number; h?: number }> => {
    const known = sizes.get(paneId);
    if (known?.at === at) return known;
    let size: { w?: number; h?: number } = {};
    try {
      const snap = await layer.snapshot(w, { maxNodes: 1, maxDepth: 0 });
      const rect = (snap.nodes.find((n) => n.depth === 0) ?? snap.nodes[0])?.rect;
      if (rect && rect.w > 0 && rect.h > 0) size = { w: rect.w, h: rect.h };
    } catch {
      /* no size: the act still has its words */
    }
    // a picture that was not scaled down is the window at full size
    if (size.w === undefined && shot.w > 0 && shot.h > 0 && shot.w < maxW) size = { w: shot.w, h: shot.h };
    sizes.set(paneId, { at, ...size });
    return size;
  };
  const lastAct = async (paneId: string, layer: UiaLayer, w: UiaWindow, app: string, shot: UiaShot, maxW: number): Promise<DesktopShotAct | undefined> => {
    const a = driver.lastAct(w.handle);
    const age = a ? now() - Date.parse(a.at) : NaN;
    if (!a || !(age >= 0 && age < ACT_RECENT_MS)) return undefined;
    const { w: ww, h: wh } = await windowSize(paneId, layer, w, a.at, shot, maxW);
    const out: DesktopShotAct = { verb: a.verb, label: a.label, at: a.at, age_ms: age, app: appWord(app) };
    if (ww && wh) {
      Object.assign(out, { win_w: ww, win_h: wh });
      if (a.point) Object.assign(out, { x: share(a.point.x / ww), y: share(a.point.y / wh) });
      if (a.rect) out.box = { x: share(a.rect.x / ww), y: share(a.rect.y / wh), w: share(a.rect.w / ww), h: share(a.rect.h / wh) };
    }
    return out;
  };
  // cu25: only a window this node's Open app started (and has not just found open) is closed
  const closeWindow = launch
    ? async (paneId: string): Promise<UiaCloseResult> => {
        const e = opened.get(paneId);
        if (!e?.opener) throw Object.assign(new Error(NOT_OPENED_BY_KHEIRA_MESSAGE), { code: "E_NOT_ALLOWED" });
        const layer = await deps.layer();
        if (!layer) throw new UiaError("uia_unavailable", "this node has no Windows desktop session to close a window in (the UI Automation helper is not running in the owner's session)");
        if (!layer.closeWindow) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot close windows (it needs the newer helper)");
        const r = await layer.closeWindow(e.window);
        // a save question leaves the window, and the row, as they were
        if (r.state !== "asks_to_save") {
          opened.delete(paneId);
          sizes.delete(paneId);
        }
        return r;
      }
    : undefined;
  return {
    runner: new DesktopOpRunner(deps),
    driver,
    ...(launch ? { launch } : {}),
    ...(closeWindow ? { closeWindow } : {}),
    async panes() {
      if (opened.size) await look();
      return rows();
    },
    known() {
      if (opened.size && !looking && now() - lastLook > 2_000) void look();
      return rows();
    },
    async shot(paneId, opts = {}) {
      const e = opened.get(paneId);
      if (!e) throw new UiaError("uia_no_window", `no desktop window ${paneId} was started by Open app (or it was closed)`);
      const layer = await deps.layer();
      if (!layer) throw new UiaError("uia_unavailable", "this node has no Windows desktop session to take a picture in");
      if (!layer.capture) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot take pictures (it needs the newer helper)");
      const w = (await layer.windows()).find((x) => x.handle === e.window.handle && x.pid === e.window.pid);
      if (!w) {
        opened.delete(paneId);
        sizes.delete(paneId);
        throw new UiaError("uia_no_window", "that window was closed on the machine");
      }
      const shot = await layer.capture(w, opts);
      const act = await lastAct(paneId, layer, w, e.row.app, shot, opts.maxW ?? UIA_SHOT_MAX_W);
      return act ? { ...shot, act } : shot;
    },
    ...(refresh ? { refresh } : {}),
    async close() {
      await close?.();
    },
  };
}

export interface HelperLayerOptions {
  /** Path of uia-helper.ps1 (default: the one beside this file). */
  scriptPath?: string;
  /** `direct`: this process runs in the owner's session. `task`: it runs as SYSTEM in session 0 (needs `user`). Default: from the environment. */
  mode?: "direct" | "task";
  /** The logged-in user the helper runs as (task mode), DOMAIN\\user or user. Default: console user lookup, falling back to $TRELLIS_UIA_USER. */
  user?: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam: looks up the user currently signed in at the console session. Default: query/WTS via exec.powershell. */
  consoleUser?: () => Promise<string | undefined> | string | undefined;
  /** Test seam: replaces startHelper. */
  start?: (o: Parameters<typeof startHelper>[0]) => Promise<StartedHelper>;
  exec?: HelperExec;
  timeoutMs?: number;
  /** Where a failed helper start is told (once, with the reason, never the token). Default: console.error. */
  onError?: (message: string) => void;
}

const here = path.dirname(fileURLToPath(import.meta.url));

/** A PowerShell single-quoted string. */
const psq = (s: string): string => `'${s.replace(/'/g, "''")}'`;

function psExec(): HelperExec {
  return {
    powershell: (script) =>
      new Promise((resolve) => {
        const c = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { windowsHide: true });
        let stdout = "";
        let stderr = "";
        c.stdout.on("data", (d) => (stdout += d));
        c.stderr.on("data", (d) => (stderr += d));
        c.on("error", (e) => resolve({ code: 1, stdout, stderr: String(e) }));
        c.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
      }),
    spawnHelper: (args) => {
      const c = spawn("powershell.exe", args, { windowsHide: true, stdio: "ignore" });
      return { pid: c.pid, kill: () => void c.kill() };
    },
  };
}

export const NOBODY_SIGNED_IN = "nobody is signed in on this machine";

export type HelperModeResult =
  | { mode: "direct" | "task"; user?: string; reason?: undefined }
  | { mode?: undefined; user?: undefined; reason: string };

/** Finds the user signed in at the active console session via quser using the existing PowerShell exec. */
async function queryConsoleUser(exec: HelperExec): Promise<string | undefined> {
  const r = await exec.powershell(
    "$l = quser 2>$null | Select-String '\\s+console\\s+\\d+\\s+Active' | Select-Object -First 1; if ($l) { ($l.ToString().Trim() -replace '^>', '' -split '\\s+')[0] }",
  );
  if (r.code !== 0) return undefined;
  const user = r.stdout.trim();
  return user || undefined;
}

/** The mode this process can start the helper in: `direct` for a user process, `task` for SYSTEM (its name ends in $), when a user is found at the console or named by TRELLIS_UIA_USER. */
export function helperMode(
  env: NodeJS.ProcessEnv = process.env,
  lookup?: () => string | undefined,
): HelperModeResult {
  const forced = env.TRELLIS_UIA_MODE === "direct" || env.TRELLIS_UIA_MODE === "task" ? env.TRELLIS_UIA_MODE : undefined;
  const isSystem = (env.USERNAME ?? "").endsWith("$");
  const mode = forced ?? (isSystem ? "task" : "direct");
  const envUser = env.TRELLIS_UIA_USER?.trim() || undefined;
  if (mode === "direct") {
    return { mode, ...(envUser ? { user: envUser } : {}) };
  }
  const consoleUser = lookup?.()?.trim() || undefined;
  const user = consoleUser ?? envUser;
  if (!user) return { reason: NOBODY_SIGNED_IN }; // session 0 and nobody signed in
  return { mode, user };
}

/**
 * A UiaLayer that starts the user-session helper on first use and keeps it. `layer()` answers undefined (the drivers then say
 * "no Windows desktop session") when this is not a Windows node, no user is configured for a SYSTEM node, or the helper did not
 * come up (a failed start is tried again on the next call, not remembered forever).
 */
export function helperLayer(o: HelperLayerOptions = {}): { layer(): Promise<UiaLayer | undefined>; close(): Promise<void> } {
  let hub: UiaHelperHub | undefined;
  let started: Promise<StartedHelper> | undefined;
  let helper: StartedHelper | undefined;
  let told = false;
  const exec = o.exec ?? psExec();
  const tellOnce = (e: unknown) => {
    if (told) return; // one line per outage, not one per desktop call
    told = true;
    const msg = `desktop helper did not start: ${e instanceof Error ? e.message : String(e)}`;
    try {
      (o.onError ?? ((m: string) => console.error(`[trellis] ${m}`)))(msg);
    } catch {
      /* a logging failure must not break the call */
    }
  };
  return {
    async layer() {
      if (helper?.client.alive) return helper.client;
      let how: HelperModeResult;
      if (o.mode) {
        how = { mode: o.mode, ...(o.user ? { user: o.user } : {}) };
      } else {
        const env = o.env ?? process.env;
        const forced = env.TRELLIS_UIA_MODE === "direct" || env.TRELLIS_UIA_MODE === "task" ? env.TRELLIS_UIA_MODE : undefined;
        const isSystem = (env.USERNAME ?? "").endsWith("$");
        const needsLookup = (forced ?? (isSystem ? "task" : "direct")) === "task" && !o.user;
        const found = needsLookup
          ? o.consoleUser
            ? await o.consoleUser()
            : await queryConsoleUser(exec)
          : undefined;
        how = helperMode(env, () => found);
      }
      if (!how.mode || (how.mode === "task" && !(o.user ?? how.user))) {
        if (how.reason) tellOnce(new Error(how.reason));
        return undefined;
      }
      if (!started) {
        hub = new UiaHelperHub();
        const h = hub;
        started = (o.start ?? startHelper)({
          hub: h,
          exec,
          mode: how.mode,
          scriptPath: o.scriptPath ?? path.join(here, "helper", "uia-helper.ps1"),
          ...(o.user ?? how.user ? { user: (o.user ?? how.user)! } : {}),
          ...(o.timeoutMs ? { timeoutMs: o.timeoutMs } : {}),
          async writeTokenFile(token) {
            const name = `trellis-uia-${crypto.randomBytes(6).toString("hex")}.tok`;
            const named = how.mode === "task" ? (o.user ?? how.user) : undefined;
            if (!named) {
              const f = path.join(os.tmpdir(), name);
              await fs.promises.writeFile(f, token, { mode: 0o600 }); // the helper reads it once and deletes it
              return f;
            }
            // A SYSTEM aux's temp folder (C:\Windows\Temp) is not readable by the signed-in user the helper runs as, so the
            // one-use token goes to the folder the live workaround already uses, and that user is granted read on the file.
            const dir = path.join((o.env ?? process.env).ProgramData || "C:\\ProgramData", "Trellis", "uiatmp");
            await fs.promises.mkdir(dir, { recursive: true });
            const f = path.join(dir, name);
            await fs.promises.writeFile(f, token, { mode: 0o600 });
            const r = await exec.powershell(`icacls ${psq(f)} /grant ${psq(`${named}:(R)`)}`);
            if (r.code !== 0) {
              await fs.promises.rm(f, { force: true });
              throw new Error(`could not give ${named} read access to the helper token file: ${(r.stderr || r.stdout).trim().slice(0, 200) || `exit ${r.code}`}`);
            }
            return f;
          },
        });
      }
      try {
        helper = await started;
        told = false; // up again: a later failure is news again
        return helper.client;
      } catch (e) {
        started = undefined;
        tellOnce(e);
        await hub?.close().catch(() => undefined);
        return undefined;
      }
    },
    async close() {
      const s = helper;
      helper = undefined;
      started = undefined;
      await s?.stop().catch(() => undefined);
      await hub?.close().catch(() => undefined);
    },
  };
}
