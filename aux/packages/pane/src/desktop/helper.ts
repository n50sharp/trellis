// The real UIA layer (R75-8): a client for the user-session helper (helper/uia-helper.ps1) and the code that starts it.
//
// Why a helper: TrellisAux and trellisd run as SYSTEM in session 0, which has an empty desktop (spike section 2: 0 top-level
// windows over ssh). UI Automation only sees the desktop of the process that calls it, so the calls are made by a small
// PowerShell process in the owner's session. It connects OUT to a loopback listener of this node (a one-use token proves it
// is the helper we started); nothing else listens, nothing is exposed on the network.
//
// Launch paths: `direct` (aux already runs in the owner's session, for a user-level install) spawns powershell itself; `task`
// (aux is SYSTEM in session 0) registers a ONE-OFF scheduled task whose principal is the logged-in user with LogonType
// Interactive and RunLevel Limited (the PowerShell form of schtasks /IT, proven in the spike: the helper starts in session 1
// about 1.5 s later), and always unregisters it when the helper ends. It never creates or changes TrellisAux or TrellisBoot.

import net from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  UiaError,
  UIA_SHOT_MAX_W,
  UIA_SHOT_QUALITY,
  type UiaActVerb,
  type UiaErrorCode,
  type UiaEvent,
  type UiaLaunchRequest,
  type UiaLayer,
  type UiaReadWhat,
  type UiaShot,
  type UiaSnapshot,
  type UiaStartApp,
  type UiaWindow,
} from "./types.ts";

export interface HelperHello {
  pid: number;
  session: number;
  user: string;
  elevated: boolean;
}

interface Pending {
  resolve(v: unknown): void;
  reject(e: unknown): void;
  timer: NodeJS.Timeout;
}

const CODES = new Set<string>(["uia_unavailable", "uia_no_window", "uia_elevated", "uia_stale", "uia_not_supported", "uia_failed", "uia_timeout"]);

/** Speaks to one connected helper. Every method can throw a UiaError. */
export class UiaHelperClient implements UiaLayer {
  readonly hello: HelperHello;
  private readonly socket: net.Socket;
  private readonly pending = new Map<number, Pending>();
  private readonly sinks = new Map<string, (e: UiaEvent) => void>();
  private seq = 0;
  private closed = false;
  private onClosed: (() => void)[] = [];
  /** Milliseconds a request may take before it is a `uia_timeout` (a snapshot of a big window can take seconds). */
  timeoutMs = 60_000;

  constructor(socket: net.Socket, hello: HelperHello, rest: string) {
    this.socket = socket;
    this.hello = hello;
    let buf = rest;
    const drain = () => {
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.line(line);
      }
    };
    socket.setEncoding("utf8");
    socket.on("data", (d: string) => {
      buf += d;
      drain();
    });
    const end = () => {
      if (this.closed) return;
      this.closed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new UiaError("uia_unavailable", "the UI Automation helper stopped"));
      }
      this.pending.clear();
      for (const f of this.onClosed) f();
    };
    socket.on("close", end);
    socket.on("error", end);
    drain();
  }

  private line(line: string): void {
    let m: { id?: number; ok?: boolean; r?: unknown; e?: { code?: string; message?: string }; ev?: UiaEvent; rec?: string };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.ev && m.rec) {
      this.sinks.get(m.rec)?.(m.ev);
      return;
    }
    const p = m.id !== undefined ? this.pending.get(m.id) : undefined;
    if (!p) return;
    this.pending.delete(m.id!);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.r ?? null);
    else p.reject(new UiaError((CODES.has(m.e?.code ?? "") ? m.e!.code : "uia_failed") as UiaErrorCode, m.e?.message ?? "the helper failed without a message"));
  }

  get alive(): boolean {
    return !this.closed;
  }
  onClose(f: () => void): void {
    if (this.closed) f();
    else this.onClosed.push(f);
  }

  request<T = unknown>(m: string, p: Record<string, unknown> = {}, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.closed) return Promise.reject(new UiaError("uia_unavailable", "the UI Automation helper is not running"));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new UiaError("uia_timeout", `the UI Automation helper did not answer ${m} within ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs);
      timer.unref?.();
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      this.socket.write(JSON.stringify({ id, m, p }) + "\n", (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          reject(new UiaError("uia_unavailable", `cannot reach the UI Automation helper: ${err.message}`));
        }
      });
    });
  }

  async windows(): Promise<UiaWindow[]> {
    return ((await this.request<UiaWindow[] | null>("windows")) ?? []).map((w) => ({ ...w, pid: Number(w.pid), handle: String(w.handle) }));
  }
  async snapshot(win: UiaWindow, opts: { maxNodes?: number; maxDepth?: number } = {}): Promise<UiaSnapshot> {
    const s = await this.request<UiaSnapshot>("snapshot", { handle: win.handle, ...opts });
    const nodes = s.nodes.map((n) => ({ ...n, patterns: Array.isArray(n.patterns) ? n.patterns : n.patterns ? [String(n.patterns)] : [] }));
    return { ...s, window: { ...s.window, handle: String(s.window.handle) }, nodes };
  }
  async act(win: UiaWindow, runtimeId: string, verb: UiaActVerb, value?: string): Promise<void> {
    await this.request("act", { handle: win.handle, runtimeId, verb, ...(value !== undefined ? { value } : {}) });
  }
  async read(win: UiaWindow, runtimeId: string, what: UiaReadWhat): Promise<string> {
    return String((await this.request("read", { handle: win.handle, runtimeId, what })) ?? "");
  }
  async closeCreated(win: UiaWindow, runtimeId: string): Promise<void> {
    await this.request("closeCreated", { handle: win.handle, runtimeId }, 30_000);
  }
  /** R81: the Start menu apps. A one-item answer arrives as the item itself (PowerShell unrolls arrays), so both shapes are read. */
  async apps(): Promise<UiaStartApp[]> {
    const r = await this.request<UiaStartApp[] | UiaStartApp | null>("apps", {}, 30_000);
    const list = Array.isArray(r) ? r : r ? [r] : [];
    return list.filter((a) => a && a.name && a.appId).map((a) => ({ name: String(a.name), appId: String(a.appId) }));
  }
  /** R81: starts an app in the owner's session and waits (the helper waits up to 15 s) for its new window. */
  async launch(req: UiaLaunchRequest & { args?: string[] }): Promise<UiaWindow> {
    // R98: for a command line `exe` is a full program path and `args` its arguments (the helper tells it from a built-in by the path)
    const w = await this.request<UiaWindow>("launch", { ...(req.exe ? { exe: req.exe } : {}), ...(req.args ? { args: req.args.map(String) } : {}), ...(req.appId ? { appId: req.appId } : {}), ...(req.title ? { title: req.title } : {}) }, 40_000);
    return { ...w, pid: Number(w.pid), handle: String(w.handle) };
  }
  /** R100a: one JPEG of the window. A helper started before this op existed answers "unknown method capture". */
  async capture(win: UiaWindow, opts: { maxW?: number; quality?: number } = {}): Promise<UiaShot> {
    let r: { jpeg?: unknown; w?: unknown; h?: unknown } | null;
    try {
      r = await this.request("capture", { handle: win.handle, maxW: opts.maxW ?? UIA_SHOT_MAX_W, quality: opts.quality ?? UIA_SHOT_QUALITY }, 30_000);
    } catch (e) {
      if (e instanceof UiaError && /unknown method capture/.test(e.message)) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot take pictures (it needs the newer helper)");
      throw e;
    }
    if (!r || typeof r.jpeg !== "string" || !r.jpeg) throw new UiaError("uia_failed", "the helper gave no picture of the window");
    return { jpeg: r.jpeg, w: Number(r.w) || 0, h: Number(r.h) || 0 };
  }
  async isElevated(win: UiaWindow): Promise<boolean | undefined> {
    const r = await this.request<boolean | null>("isElevated", { handle: win.handle });
    return r === null ? undefined : r;
  }
  async record(win: UiaWindow, onEvent: (e: UiaEvent) => void): Promise<{ stop(): Promise<void> }> {
    const rec = `r${++this.seq}`;
    this.sinks.set(rec, onEvent);
    try {
      await this.request("recordStart", { handle: win.handle, rec });
    } catch (e) {
      this.sinks.delete(rec);
      throw e;
    }
    return {
      stop: async () => {
        this.sinks.delete(rec);
        await this.request("recordStop", {}, 10_000).catch(() => undefined);
      },
    };
  }
  async quit(): Promise<void> {
    await this.request("quit", {}, 3_000).catch(() => undefined);
    this.socket.destroy();
  }
}

/**
 * The loopback listener the helper connects to. One helper, one token (generated here, never logged); a connection that does
 * not open with the token is dropped.
 */
export class UiaHelperHub {
  readonly token: string;
  private server: net.Server | undefined;
  private waiters: { resolve(c: UiaHelperClient): void; reject(e: unknown): void; timer: NodeJS.Timeout }[] = [];
  private client: UiaHelperClient | undefined;
  port = 0;

  constructor(token: string = randomBytes(24).toString("hex")) {
    this.token = token;
  }

  async listen(): Promise<number> {
    if (this.server) return this.port;
    const srv = net.createServer((sock) => this.accept(sock));
    this.server = srv;
    await new Promise<void>((res, rej) => {
      srv.once("error", rej);
      srv.listen(0, "127.0.0.1", () => res());
    });
    this.port = (srv.address() as net.AddressInfo).port;
    return this.port;
  }

  private accept(sock: net.Socket): void {
    sock.setEncoding("utf8");
    let buf = "";
    const timer = setTimeout(() => sock.destroy(), 10_000);
    timer.unref?.();
    const onData = (d: string) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      sock.off("data", onData);
      clearTimeout(timer);
      let h: (HelperHello & { hello?: boolean; token?: string }) | undefined;
      try {
        h = JSON.parse(buf.slice(0, i));
      } catch {
        h = undefined;
      }
      const a = Buffer.from(String(h?.token ?? ""));
      const b = Buffer.from(this.token);
      if (!h || h.hello !== true || a.length !== b.length || !timingSafeEqual(a, b) || this.client?.alive) {
        sock.destroy();
        return;
      }
      const c = new UiaHelperClient(sock, { pid: Number(h.pid), session: Number(h.session), user: String(h.user), elevated: h.elevated === true }, buf.slice(i + 1));
      this.client = c;
      for (const w of this.waiters.splice(0)) {
        clearTimeout(w.timer);
        w.resolve(c);
      }
    };
    sock.on("data", onData);
    sock.on("error", () => undefined);
  }

  /** The connected helper (waits for it up to `timeoutMs`). */
  helper(timeoutMs = 20_000): Promise<UiaHelperClient> {
    if (this.client?.alive) return Promise.resolve(this.client);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new UiaError("uia_unavailable", "the UI Automation helper did not start in the owner's desktop session (is a user logged in at the console?)"));
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push({ resolve, reject, timer });
    });
  }

  async close(): Promise<void> {
    await this.client?.quit().catch(() => undefined);
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = undefined;
  }
}

// --- starting the helper in the owner's session --------------------------------------------------------------------------

const psq = (s: string): string => `'${s.replace(/'/g, "''")}'`;

export interface HelperLaunch {
  /** Path of uia-helper.ps1 on this machine. */
  scriptPath: string;
  port: number;
  /** A file holding the token, readable by the user the helper runs as; the helper reads it and deletes it. */
  tokenFile: string;
  /** The logged-in user the task runs as (DOMAIN\\user or user). */
  user: string;
  taskName?: string;
}

/** The PowerShell that registers and starts the one-off /IT task (spike: run-in-session1.ps1). */
export function registerTaskScript(l: HelperLaunch): string {
  const name = l.taskName ?? `trellis-uia-${randomBytes(4).toString("hex")}`;
  const arg = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${l.scriptPath}" -Port ${l.port} -TokenFile "${l.tokenFile}"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$name = ${psq(name)}`,
    `$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${psq(arg)}`,
    `$principal = New-ScheduledTaskPrincipal -UserId ${psq(l.user)} -LogonType Interactive -RunLevel Limited`,
    "$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries",
    "Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null",
    "Start-ScheduledTask -TaskName $name",
    "Write-Output $name",
  ].join("\n");
}

/** Removes the one-off task (always, when the helper ends or fails to start). */
export function unregisterTaskScript(taskName: string): string {
  return `Stop-ScheduledTask -TaskName ${psq(taskName)} -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName ${psq(taskName)} -Confirm:$false -ErrorAction SilentlyContinue`;
}

export interface HelperExec {
  /** Runs `powershell.exe -NoProfile -NonInteractive -Command <script>` and returns its output. */
  powershell(script: string): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Starts the helper in this session and returns its pid (direct launch). */
  spawnHelper(args: string[]): { pid?: number; kill(): void };
}

export interface StartedHelper {
  client: UiaHelperClient;
  /** Ends the helper and removes its task. */
  stop(): Promise<void>;
}

/**
 * Starts the helper and waits for it to connect. `mode: "direct"` when this process already runs in the owner's session,
 * `"task"` when it runs as SYSTEM in session 0.
 */
export async function startHelper(o: {
  hub: UiaHelperHub;
  exec: HelperExec;
  mode: "direct" | "task";
  scriptPath: string;
  user?: string;
  writeTokenFile(token: string): Promise<string>;
  timeoutMs?: number;
}): Promise<StartedHelper> {
  const port = await o.hub.listen();
  const tokenFile = await o.writeTokenFile(o.hub.token);
  let taskName: string | undefined;
  let proc: { kill(): void } | undefined;
  const cleanup = async () => {
    if (taskName) await o.exec.powershell(unregisterTaskScript(taskName)).catch(() => undefined);
    proc?.kill();
  };
  try {
    if (o.mode === "direct") {
      proc = o.exec.spawnHelper(["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", o.scriptPath, "-Port", String(port), "-TokenFile", tokenFile]);
    } else {
      if (!o.user) throw new UiaError("uia_unavailable", "no logged-in user to start the helper for");
      const r = await o.exec.powershell(registerTaskScript({ scriptPath: o.scriptPath, port, tokenFile, user: o.user }));
      if (r.code !== 0) throw new UiaError("uia_unavailable", `could not start the helper in the owner's session: ${r.stderr.trim().slice(0, 300) || `exit ${r.code}`}`);
      taskName = r.stdout.trim().split(/\r?\n/).pop();
    }
    const client = await o.hub.helper(o.timeoutMs ?? 20_000);
    client.onClose(() => void cleanup());
    return {
      client,
      stop: async () => {
        await client.quit().catch(() => undefined);
        await cleanup();
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
