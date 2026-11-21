// Privileged OS helpers for scripts/e2e004 (Linux root in Ubuntu 24.04 LXD and Windows LocalSystem / Admin).
// Mirrors core/e2e/helpers_{linux,windows}_test.go + e2e003_{linux,windows}_test.go without requiring Go on Windows.

import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

export const IS_WIN = process.platform === "win32";
export const UPSTREAM_HOST = "trellis-test-upstream.test";

export function randHex(bytes: number): string {
  return randomBytes(bytes).toString("hex");
}

export function requirePrivileged(): void {
  if (!IS_WIN) {
    if (typeof process.getuid !== "function" || process.getuid() !== 0) {
      throw new Error(`spec-004 e2e requires root on Linux (uid=${process.getuid?.()})`);
    }
    return;
  }
  const who = execFileSync("whoami", ["/groups"], { encoding: "utf8" });
  const isSystem = /S-1-5-18\b/.test(who);
  const isAdmin = /S-1-5-32-544\b/.test(who);
  if (!isSystem && !isAdmin) {
    throw new Error("spec-004 e2e requires LocalSystem or elevated Administrator on Windows");
  }
  try {
    execFileSync("net", ["session"], { stdio: "ignore" });
  } catch {
    if (!isSystem) {
      throw new Error("spec-004 e2e requires an elevated shell (net session failed)");
    }
  }
}

export function makeTempRoot(prefix = "trellis-test-e4-"): string {
  if (IS_WIN) {
    const base = process.env.ProgramData?.trim() || "C:\\ProgramData";
    return fs.mkdtempSync(path.join(base, prefix));
  }
  const dir = fs.mkdtempSync(path.join("/tmp", prefix));
  fs.chmodSync(dir, 0o755);
  return dir;
}

export function endpointFor(root: string, name: string): string {
  if (IS_WIN) {
    return `\\\\.\\pipe\\${name}-${process.pid}-${randHex(4)}`;
  }
  return path.join(root, `${name}.sock`);
}

export function firstNonLoopbackIPv4(): string {
  const ifaces = os.networkInterfaces();
  const seen: string[] = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    if (!addrs) continue;
    for (const a of addrs) {
      seen.push(`${name}=${a.address}`);
      if (a.family !== "IPv4" || a.internal) continue;
      if (a.address.startsWith("169.254.") || a.address === "0.0.0.0") continue;
      return a.address;
    }
  }
  throw new Error(`no up non-loopback IPv4 address for fake upstream (seen: ${seen.join(", ")})`);
}

export function hostsFilePath(): string {
  if (IS_WIN) {
    const sysRoot = process.env.SystemRoot?.trim() || "C:\\Windows";
    return path.join(sysRoot, "System32", "drivers", "etc", "hosts");
  }
  return "/etc/hosts";
}

export function flushDns(): void {
  if (IS_WIN) {
    try {
      execFileSync("ipconfig", ["/flushdns"], { stdio: "ignore" });
    } catch {
      // ignore
    }
  }
}

export async function addHostsEntries(
  ip: string,
  names: string[],
): Promise<{ restore: () => void }> {
  const hp = hostsFilePath();
  const orig = fs.readFileSync(hp);
  if (orig.includes("trellis-test-")) {
    throw new Error(`hosts file ${hp} already has trellis-test- entries (uncleaned prior run)`);
  }
  const mode = fs.statSync(hp).mode & 0o777;
  const nl = IS_WIN ? "\r\n" : "\n";
  const suffix = orig.length > 0 && !orig.toString("utf8").endsWith("\n") ? nl : "";
  const lines = names.map((n) => `${ip} ${n} # trellis-test-e2e004${nl}`).join("");
  fs.writeFileSync(hp, Buffer.concat([orig, Buffer.from(suffix + lines, "utf8")]));
  if (!IS_WIN) fs.chmodSync(hp, mode);
  flushDns();

  const dns = await import("node:dns/promises");
  for (const name of names) {
    const deadline = Date.now() + 10_000;
    for (;;) {
      try {
        const res = await dns.lookup(name, { family: 4 });
        if (res.address === ip) break;
      } catch {
        // retry
      }
      if (Date.now() >= deadline) {
        fs.writeFileSync(hp, orig);
        flushDns();
        throw new Error(`hosts entry ${name} -> ${ip} did not resolve within 10s`);
      }
      await new Promise((r) => setTimeout(r, 200));
    }
  }

  return {
    restore: () => {
      fs.writeFileSync(hp, orig);
      if (!IS_WIN) fs.chmodSync(hp, mode);
      flushDns();
    },
  };
}

export function resolveCoreBinaries(repoRoot: string): { trellisd: string; boot: string } {
  const suf = IS_WIN ? ".exe" : "";
  const archDir = process.arch === "arm64" ? "arm64" : "amd64";
  const platDir = `${IS_WIN ? "windows" : "linux"}-${archDir}`;
  const candidates = [
    process.env.TRELLIS_E2E_BIN_DIR?.trim(),
    path.join(repoRoot, "bin", platDir),
  ].filter((x): x is string => Boolean(x));

  for (const dir of candidates) {
    const trellisd = path.join(dir, `trellisd${suf}`);
    const boot = path.join(dir, `trellis-boot${suf}`);
    if (fs.existsSync(trellisd) && fs.existsSync(boot)) {
      return { trellisd, boot };
    }
  }
  throw new Error(
    `trellisd${suf} and trellis-boot${suf} not found in ${candidates.join(" or ")}; build them or set TRELLIS_E2E_BIN_DIR`,
  );
}

export interface ManagedProc {
  readonly pid: number | undefined;
  readonly child: ChildProcess;
  stdout(): string;
  stderr(): string;
  exited(): boolean;
  exitCode(): number | null;
  kill9(): Promise<void>;
  stopGraceful(timeoutMs?: number): Promise<void>;
}

export function startManagedProc(
  exe: string,
  args: string[],
  opts: { cwd?: string; env?: NodeJS.ProcessEnv; stdinPipe?: boolean } = {},
): ManagedProc {
  const child = spawn(exe, args, {
    cwd: opts.cwd,
    env: opts.env ?? process.env,
    stdio: [opts.stdinPipe ? "pipe" : "ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  const outChunks: Buffer[] = [];
  const errChunks: Buffer[] = [];
  let done = false;
  let code: number | null = null;

  child.stdout?.on("data", (d: Buffer) => outChunks.push(d));
  child.stderr?.on("data", (d: Buffer) => errChunks.push(d));

  const exitPromise = new Promise<void>((resolve) => {
    child.once("exit", (c) => {
      done = true;
      code = c ?? 0;
      resolve();
    });
    child.once("error", () => {
      done = true;
      if (code === null) code = 1;
      resolve();
    });
  });

  return {
    get pid() {
      return child.pid;
    },
    child,
    stdout: () => Buffer.concat(outChunks).toString("utf8"),
    stderr: () => Buffer.concat(errChunks).toString("utf8"),
    exited: () => done,
    exitCode: () => code,
    async kill9(): Promise<void> {
      if (done) return;
      if (IS_WIN && child.pid) {
        try {
          execFileSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
        } catch {
          child.kill("SIGKILL");
        }
      } else {
        child.kill("SIGKILL");
      }
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, 5000))]);
    },
    async stopGraceful(timeoutMs = 5000): Promise<void> {
      if (done) return;
      if (IS_WIN) {
        if (opts.stdinPipe && child.stdin && !child.stdin.destroyed) {
          child.stdin.end();
        } else if (child.pid) {
          try {
            execFileSync("taskkill", ["/F", "/T", "/PID", String(child.pid)], { stdio: "ignore" });
          } catch {
            child.kill();
          }
        }
      } else {
        child.kill("SIGTERM");
      }
      await Promise.race([exitPromise, new Promise((r) => setTimeout(r, timeoutMs))]);
      if (!done) {
        await this.kill9();
      }
    },
  };
}

export function giveToAgent(targetPath: string, agentOsUser: string, uid?: number, gid?: number): void {
  if (!IS_WIN) {
    if (uid === undefined || gid === undefined) {
      throw new Error(`giveToAgent(${targetPath}): missing uid/gid on Linux`);
    }
    const walk = (p: string) => {
      fs.chownSync(p, uid, gid);
      const st = fs.lstatSync(p);
      if (st.isDirectory()) {
        fs.chmodSync(p, 0o755);
        for (const e of fs.readdirSync(p)) walk(path.join(p, e));
      } else {
        fs.chmodSync(p, 0o644);
      }
    };
    walk(targetPath);
    return;
  }
  execFileSync("icacls", [targetPath, "/grant", `${agentOsUser}:(OI)(CI)F`, "/T", "/Q"], {
    stdio: "pipe",
  });
}

export function prepareBundlePermissions(rootDir: string): void {
  if (!IS_WIN) {
    const walk = (p: string) => {
      const st = fs.lstatSync(p);
      if (st.isDirectory()) {
        fs.chmodSync(p, 0o755);
        for (const e of fs.readdirSync(p)) walk(path.join(p, e));
      } else {
        const mode = st.mode & 0o111 ? 0o755 : 0o644;
        fs.chmodSync(p, mode);
      }
    };
    walk(rootDir);
    return;
  }
  execFileSync(
    "icacls",
    [
      rootDir,
      "/inheritance:r",
      "/grant:r",
      "*S-1-5-18:(OI)(CI)F",
      "*S-1-5-32-544:(OI)(CI)F",
      "*S-1-5-11:(OI)(CI)RX",
      "/Q",
    ],
    { stdio: "pipe" },
  );
  execFileSync("icacls", [path.join(rootDir, "*"), "/reset", "/T", "/Q"], { stdio: "pipe" });
}

export interface AgentAccountInfo {
  name: string;
  osUser: string;
  uid: number;
  gid: number;
  home: string;
  workspace: string;
}

export function lookupAgentAccounts(
  trellisdExe: string,
  commonFlags: string[],
): Map<string, AgentAccountInfo> {
  const out = execFileSync(trellisdExe, ["ctl", "agent", "list", ...commonFlags], { encoding: "utf8" });
  const map = new Map<string, AgentAccountInfo>();
  for (const line of out.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const [name, osUser, uidStr, home, workspace] = line.split("\t");
    if (!name || !osUser || !home || !workspace) continue;
    let gid = 0;
    const uid = Number(uidStr ?? "0");
    if (!IS_WIN) {
      gid = Number(execFileSync("id", ["-g", osUser], { encoding: "utf8" }).trim());
    }
    map.set(name, { name, osUser, uid, gid, home, workspace });
  }
  return map;
}

export function checkLeftovers(opts: {
  root: string;
  agentNames: string[];
  agentAccounts: AgentAccountInfo[];
}): string[] {
  const left: string[] = [];

  if (fs.existsSync(opts.root)) {
    left.push(`temp root still exists: ${opts.root}`);
  }

  const hosts = fs.readFileSync(hostsFilePath(), "utf8");
  if (hosts.includes("trellis-test-")) {
    left.push(`hosts file still contains trellis-test- entries: ${hostsFilePath()}`);
  }

  for (const ag of opts.agentAccounts) {
    if (!IS_WIN) {
      try {
        execFileSync("id", [ag.osUser], { stdio: "ignore" });
        left.push(`OS user still exists: ${ag.osUser}`);
      } catch {
        // expected: user removed
      }
      const sock = `/run/trellis/core/agent-${ag.name}.sock`;
      if (fs.existsSync(sock)) {
        left.push(`agent socket still exists: ${sock}`);
      }
    } else {
      try {
        const res = execFileSync(
          "powershell",
          ["-NoProfile", "-Command", `if (Get-LocalUser -Name '${ag.osUser}' -ErrorAction SilentlyContinue) { 'EXISTS' }`],
          { encoding: "utf8" },
        ).trim();
        if (res === "EXISTS") {
          left.push(`Windows local user still exists: ${ag.osUser}`);
        }
      } catch {
        // ignore
      }
      const pipe = `\\\\.\\pipe\\trellis-core-agent-${ag.name}`;
      if (net.isIP(pipe) === 0) {
        try {
          const fd = fs.openSync(pipe, "r+");
          fs.closeSync(fd);
          left.push(`agent pipe still exists: ${pipe}`);
        } catch (err: unknown) {
          const code = (err as NodeJS.ErrnoException)?.code;
          if (code === "EACCES" || code === "EBUSY") {
            left.push(`agent pipe still exists (${code}): ${pipe}`);
          }
        }
      }
    }
  }

  if (IS_WIN) {
    const programData = process.env.ProgramData?.trim() || "C:\\ProgramData";
    for (const dir of [programData, path.join(programData, "Trellis")]) {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (/^trellis-test/i.test(entry)) {
          left.push(`leftover Windows test dir: ${path.join(dir, entry)}`);
        }
      }
    }
  }

  return left;
}
