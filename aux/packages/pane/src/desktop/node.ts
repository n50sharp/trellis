// The node's desktop (R75-8b, v0.11.0): what aux-node needs to serve `desktop:<app>` ops and the desktop_snapshot /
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
import { UiaError, type UiaLayer, type UiaWindow } from "./types.ts";

/** Only a Windows node has a desktop to drive (UI Automation); a Linux or macOS node refuses cleanly. */
export function desktopSupported(platform: string = process.platform): boolean {
  return platform === "win32";
}

/** The pieces a node serves: the op runner (rung 0, `desktop:<app>` ops) and the snapshot/act driver (rungs 2 and 1). */
export interface NodeDesktop {
  runner: DesktopOpRunner;
  driver: DesktopDriver;
  /**
   * R81: starts a desktop app by plain name (notepad, calc, an installed program) in the signed-in user's session and returns
   * its new window. Absent on a node that is not Windows (desktopSupported() is false). Throws a UiaError with a plain message.
   */
  launch?(name: string): Promise<{ app: string; window: UiaWindow }>;
  /** Refreshes the node's learned ops (its skills folder), called before an op list or call. */
  refresh?(): Promise<void>;
  close(): Promise<void>;
}

export interface NodeDesktopOptions extends DesktopOpRunnerDeps {
  /** Default: process.platform. A node where desktopSupported(platform) is false gets no `launch`. */
  platform?: string;
  refresh?: () => Promise<void>;
  close?: () => Promise<void>;
}

/** One runner and one driver over the same layer, gate, approval and recorder. */
export function createNodeDesktop(o: NodeDesktopOptions): NodeDesktop {
  const { refresh, close, platform, ...deps } = o;
  const launch = desktopSupported(platform)
    ? async (name: string) => {
        const layer = await deps.layer();
        if (!layer) throw new UiaError("uia_unavailable", "this node has no Windows desktop session to start an app in (the UI Automation helper is not running in the owner's session)");
        return launchDesktopApp(layer, name);
      }
    : undefined;
  return {
    runner: new DesktopOpRunner(deps),
    driver: new DesktopDriver(deps),
    ...(launch ? { launch } : {}),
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
  /** The logged-in user the helper runs as (task mode), DOMAIN\\user or user. Default: $TRELLIS_UIA_USER. */
  user?: string;
  env?: NodeJS.ProcessEnv;
  /** Test seam: replaces startHelper. */
  start?: (o: Parameters<typeof startHelper>[0]) => Promise<StartedHelper>;
  exec?: HelperExec;
  timeoutMs?: number;
  /** D46: where a failed helper start is told (once, with the reason, never the token). Default: console.error. */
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

/** The mode this process can start the helper in: `direct` for a user process, `task` for SYSTEM (its name ends in $), when a user is named. */
export function helperMode(env: NodeJS.ProcessEnv = process.env): { mode: "direct" | "task"; user?: string } | undefined {
  const forced = env.TRELLIS_UIA_MODE === "direct" || env.TRELLIS_UIA_MODE === "task" ? env.TRELLIS_UIA_MODE : undefined;
  const user = env.TRELLIS_UIA_USER?.trim() || undefined;
  const isSystem = (env.USERNAME ?? "").endsWith("$");
  const mode = forced ?? (isSystem ? "task" : "direct");
  if (mode === "task" && !user) return undefined; // session 0 and no user to start the helper for
  return { mode, ...(user ? { user } : {}) };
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
      const how = o.mode ? { mode: o.mode, ...(o.user ? { user: o.user } : {}) } : helperMode(o.env);
      if (!how || (how.mode === "task" && !(o.user ?? how.user))) return undefined;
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
            // D46: a SYSTEM aux's temp folder (C:\Windows\Temp) is not readable by the signed-in user the helper runs as, so the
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
