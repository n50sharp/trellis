// Terminal tools, toolset "terminal" (story E04-S02; card T025 item 3): `shell` runs one command in the platform
// shell with the workspace as cwd; `process` starts background commands, polls their output and kills them,
// tracked per session. Timeouts and kills take the whole process tree (proc.ts).

import { execPolicy } from "./policy.ts";
import { obj, str, int, opt, oneOf } from "@earendil-works/pi-schema";
import { ToolError, fmtSeconds, type RunContext, type ToolSpec } from "./registry.ts";
import { killTree, OutputBuffer, RollingLog, spawnShell, type ShellChild } from "./proc.ts";

const always = () => true as const;
const SHELL_DEFAULT_MS = 120_000;
const SHELL_MAX_MS = 600_000;
const CAPTURE_CAP = 256 * 1024;
const KILL_GRACE_MS = 3_000;

function envOf(ctx: RunContext): Record<string, string | undefined> {
  return ctx.env ?? process.env;
}

/** Waits for 'close' after a kill; gives up after a grace period (a detached grandchild may hold a pipe). */
async function closedOrGrace(sc: ShellChild): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  let t: NodeJS.Timeout | undefined;
  const grace = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    t = setTimeout(() => {
      sc.child.stdout?.destroy();
      sc.child.stderr?.destroy();
      resolve({ code: null, signal: "SIGKILL" });
    }, KILL_GRACE_MS);
  });
  try {
    return await Promise.race([sc.closed, grace]);
  } finally {
    clearTimeout(t);
  }
}

export const shell: ToolSpec<{ command: string; timeout_ms?: number }> = {
  name: "shell",
  policy: (args, ctx) => execPolicy(args.command, ctx),
  description:
    "Run a command in the platform shell (/bin/sh on Linux, cmd.exe on Windows) with the workspace as working directory. Returns the exit code and combined stdout and stderr. On timeout the whole process tree is killed.",
  schema: obj({
    command: str({ minLength: 1, description: "Command line" }),
    timeout_ms: opt(int({ minimum: 100, maximum: SHELL_MAX_MS, description: `Default ${SHELL_DEFAULT_MS}` })),
  }),
  toolset: "terminal",
  available: always,
  timeoutMs: SHELL_MAX_MS + 10_000,
  maxResultBytes: 32_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(args, ctx, signal) {
    const timeoutMs = args.timeout_ms ?? SHELL_DEFAULT_MS;
    const out = new OutputBuffer(CAPTURE_CAP);
    const sc = spawnShell(args.command, ctx.workspace, envOf(ctx));
    let spawnError: Error | undefined;
    sc.child.once("error", (e) => (spawnError = e));
    sc.child.stdout!.on("data", (d: Buffer) => out.push(d));
    sc.child.stderr!.on("data", (d: Buffer) => out.push(d));

    let why: "timeout" | "abort" | undefined;
    let notifyKilled!: () => void;
    const killed = new Promise<void>((r) => (notifyKilled = r));
    const kill = (reason: "timeout" | "abort") => {
      if (why) return;
      why = reason;
      void killTree(sc.child);
      notifyKilled();
    };
    const timer = setTimeout(() => kill("timeout"), timeoutMs);
    const onAbort = () => kill("abort");
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
    let res: { code: number | null; signal: NodeJS.Signals | null };
    try {
      // after a kill, 'close' is awaited for a grace period only
      res = await Promise.race([sc.closed, killed.then(() => closedOrGrace(sc))]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
    if (spawnError) throw new ToolError("E_INTERNAL", `could not start shell: ${spawnError.message}`);
    const text = out.text();
    if (why === "timeout") {
      return { text: `E_TIMEOUT timed out after ${fmtSeconds(timeoutMs)}; process tree killed\n${text}`, isError: true, details: { timedOut: true } };
    }
    if (why === "abort") return { text: `E_STOPPED aborted; process tree killed\n${text}`, isError: true, details: { aborted: true } };
    const code = res.code;
    const head = code === null ? `killed by ${res.signal ?? "signal"}` : `exit code ${code}`;
    return { text: `${head}\n${text}`, isError: code !== 0, details: { exitCode: code, signal: res.signal } };
  },
};

interface BgProc {
  id: string;
  command: string;
  sc: ShellChild;
  log: RollingLog;
  cursor: number;
  exit?: { code: number | null; signal: NodeJS.Signals | null };
  startedAt: number;
}

function procs(ctx: RunContext): Map<string, BgProc> {
  const s = ctx.state;
  if (!s.cleanups.some((c) => (c as any).__trellisProcCleanup)) {
    const cleanup = async () => {
      const all = [...(s.processes as Map<string, BgProc>).values()].filter((p) => !p.exit);
      await Promise.all(all.map(async (p) => {
        await killTree(p.sc.child);
        await closedOrGrace(p.sc);
      }));
    };
    (cleanup as any).__trellisProcCleanup = true;
    s.cleanups.push(cleanup);
  }
  return s.processes as Map<string, BgProc>;
}

function statusLine(p: BgProc): string {
  if (!p.exit) return `${p.id} running (pid ${p.sc.child.pid}): ${p.command}`;
  const how = p.exit.code === null ? `killed by ${p.exit.signal ?? "signal"}` : `exited with code ${p.exit.code}`;
  return `${p.id} ${how}: ${p.command}`;
}

export const processTool: ToolSpec<{ action: "start" | "poll" | "kill" | "list"; command?: string; id?: string; wait_ms?: number }> = {
  name: "process",
  policy: (args, ctx) => (args.action === "start" && args.command ? execPolicy(args.command, ctx) : null),
  description:
    "Manage background commands in the workspace. action=start with command returns an id; action=poll with id returns new output and status (wait_ms waits up to that long for exit); action=kill stops the whole tree; action=list shows all.",
  schema: obj({
    action: oneOf(["start", "poll", "kill", "list"]),
    command: opt(str({ minLength: 1, description: "start: command line" })),
    id: opt(str({ description: "poll/kill: process id from start" })),
    wait_ms: opt(int({ minimum: 0, maximum: 60_000, description: "poll: wait up to this long for the process to exit" })),
  }),
  toolset: "terminal",
  available: always,
  timeoutMs: 90_000,
  maxResultBytes: 32_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(args, ctx) {
    const table = procs(ctx);
    switch (args.action) {
      case "start": {
        if (!args.command) throw new ToolError("E_BAD_REQUEST", "start needs command");
        const id = `p${ctx.state.nextProcessId++}`;
        const sc = spawnShell(args.command, ctx.workspace, envOf(ctx));
        const p: BgProc = { id, command: args.command, sc, log: new RollingLog(CAPTURE_CAP), cursor: 0, startedAt: Date.now() };
        sc.child.stdout!.on("data", (d: Buffer) => p.log.push(d));
        sc.child.stderr!.on("data", (d: Buffer) => p.log.push(d));
        sc.closed.then((r) => (p.exit = r));
        table.set(id, p);
        return { text: `started ${id} (pid ${sc.child.pid})`, details: { id, pid: sc.child.pid } };
      }
      case "poll": {
        const p = table.get(args.id ?? "");
        if (!p) throw new ToolError("E_NOT_FOUND", `no process ${args.id ?? "(missing id)"}; use action=list`);
        if (!p.exit && args.wait_ms) {
          let t: NodeJS.Timeout | undefined;
          await Promise.race([p.sc.closed, new Promise((r) => (t = setTimeout(r, args.wait_ms)))]);
          clearTimeout(t);
        }
        const out = p.log.since(p.cursor);
        p.cursor = p.log.end;
        return { text: `${statusLine(p)}\n${out || "(no new output)"}`, details: { id: p.id, running: !p.exit, exitCode: p.exit?.code ?? null } };
      }
      case "kill": {
        const p = table.get(args.id ?? "");
        if (!p) throw new ToolError("E_NOT_FOUND", `no process ${args.id ?? "(missing id)"}; use action=list`);
        if (!p.exit) {
          await killTree(p.sc.child);
          p.exit = await closedOrGrace(p.sc);
        }
        return { text: statusLine(p), details: { id: p.id } };
      }
      case "list": {
        if (table.size === 0) return "no background processes";
        return [...table.values()].map(statusLine).join("\n");
      }
    }
  },
};

export const terminalTools: ToolSpec[] = [shell, processTool];
