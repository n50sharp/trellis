// Process helpers for the terminal tools (story E04-S02; card T025 item 3 `shell`, `process`).
// The platform shell is `/bin/sh -c` on Linux and `cmd.exe /d /s /c` on Windows. A process tree is killed with a
// negative pid (the child leads its own process group, spawned detached) on Linux and `taskkill /t /f /pid` on
// Windows. Completion is awaited on 'close', not 'exit', so all output is in.

import { spawn, type ChildProcess } from "node:child_process";

export interface ShellChild {
  child: ChildProcess;
  /** Resolves on 'close' with the exit code (null when killed by a signal) and signal. */
  closed: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
}

export function spawnShell(command: string, cwd: string, env: Record<string, string | undefined>): ShellChild {
  const isWin = process.platform === "win32";
  const child = isWin
    ? spawn(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", `"${command}"`], {
        cwd,
        env,
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      })
    : spawn("/bin/sh", ["-c", command], { cwd, env, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal }));
    child.once("error", () => resolve({ code: null, signal: null }));
  });
  return { child, closed };
}

/** Kills the whole tree of `child`. Resolves once taskkill has run (Windows) or the signal is sent (Linux). */
export async function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (pid === undefined) return;
  if (process.platform === "win32") {
    await new Promise<void>((resolve) => {
      const tk = spawn("taskkill", ["/t", "/f", "/pid", String(pid)], { stdio: "ignore", windowsHide: true });
      tk.once("close", () => resolve());
      tk.once("error", () => {
        try {
          child.kill();
        } catch {
          // already gone
        }
        resolve();
      });
    });
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      child.kill("SIGKILL");
    } catch {
      // already gone
    }
  }
}

/** Collects output up to `cap` bytes; beyond that keeps counting and keeps the last `cap/4` bytes as a tail. */
export class OutputBuffer {
  private head: Buffer[] = [];
  private headLen = 0;
  private tail: Buffer = Buffer.alloc(0);
  total = 0;
  private readonly cap: number;
  constructor(cap: number) {
    this.cap = cap;
  }

  push(chunk: Buffer): void {
    this.total += chunk.length;
    if (this.headLen < this.cap) {
      const take = chunk.subarray(0, this.cap - this.headLen);
      this.head.push(take);
      this.headLen += take.length;
      chunk = chunk.subarray(take.length);
    }
    if (chunk.length) {
      const keep = Math.max(1, Math.floor(this.cap / 4));
      this.tail = Buffer.concat([this.tail, chunk]);
      if (this.tail.length > keep) this.tail = this.tail.subarray(this.tail.length - keep);
    }
  }

  text(): string {
    const h = Buffer.concat(this.head).toString("utf8");
    if (this.total <= this.cap) return h;
    const dropped = this.total - this.headLen - this.tail.length;
    return `${h}\n[output cut: ${dropped} bytes dropped]\n${this.tail.toString("utf8")}`;
  }
}

/** A bounded rolling log for background processes: keeps the newest `cap` bytes and a running offset. */
export class RollingLog {
  private buf: Buffer = Buffer.alloc(0);
  /** Absolute offset of buf[0] in the full stream. */
  private base = 0;
  private readonly cap: number;
  constructor(cap: number) {
    this.cap = cap;
  }

  push(chunk: Buffer): void {
    this.buf = Buffer.concat([this.buf, chunk]);
    if (this.buf.length > this.cap) {
      const drop = this.buf.length - this.cap;
      this.buf = this.buf.subarray(drop);
      this.base += drop;
    }
  }

  get end(): number {
    return this.base + this.buf.length;
  }

  /** Text from absolute offset `from` to the end, with a note when older bytes were dropped. */
  since(from: number): string {
    let note = "";
    if (from < this.base) {
      note = `[${this.base - from} older bytes dropped]\n`;
      from = this.base;
    }
    return note + this.buf.subarray(from - this.base).toString("utf8");
  }
}
