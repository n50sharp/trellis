// Minimal JSON-RPC 2.0 LF-framed client and CLI invocation helpers for scripts/e2e004.

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import net from "node:net";

export class RpcError extends Error {
  readonly code: string;
  readonly data?: unknown;

  constructor(code: string, message: string, data?: unknown) {
    super(`${code}: ${message}`);
    this.code = code;
    this.data = data;
  }
}

export class LineRpcClient {
  private readonly socket: net.Socket;
  private readonly pending = new Map<string, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();
  private rxBuf = Buffer.alloc(0);
  private closed = false;

  private constructor(socket: net.Socket) {
    this.socket = socket;
    socket.on("data", (chunk: Buffer) => {
      this.rxBuf = Buffer.concat([this.rxBuf, chunk]);
      let nl: number;
      while ((nl = this.rxBuf.indexOf(0x0a)) !== -1) {
        const line = this.rxBuf.subarray(0, nl).toString("utf8").trim();
        this.rxBuf = this.rxBuf.subarray(nl + 1);
        if (!line) continue;
        let msg: { id?: string; result?: unknown; error?: { code?: number; message?: string; data?: { code?: string } } };
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        if (msg.id && this.pending.has(msg.id)) {
          const p = this.pending.get(msg.id)!;
          this.pending.delete(msg.id);
          if (msg.error) {
            const errCode = msg.error.data?.code ?? String(msg.error.code ?? "E_INTERNAL");
            p.reject(new RpcError(errCode, msg.error.message ?? "rpc error", msg.error.data));
          } else {
            p.resolve(msg.result);
          }
        }
      }
    });
    socket.on("error", (err) => this.failAll(err));
    socket.on("close", () => {
      this.closed = true;
      this.failAll(new Error("socket closed"));
    });
  }

  private failAll(err: Error): void {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
  }

  static connect(endpoint: string, timeoutMs = 5000): Promise<LineRpcClient> {
    return new Promise((resolve, reject) => {
      const sock = net.createConnection({ path: endpoint });
      const timer = setTimeout(() => {
        sock.destroy();
        reject(new Error(`timeout connecting to ${endpoint}`));
      }, timeoutMs);
      sock.once("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      sock.once("connect", () => {
        clearTimeout(timer);
        resolve(new LineRpcClient(sock));
      });
    });
  }

  call<R = unknown>(method: string, params: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<R> {
    if (this.closed) return Promise.reject(new Error(`rpc closed before ${method}`));
    const id = randomUUID();
    const line = JSON.stringify({ jsonrpc: "2.0", id, request_id: id, method, params }) + "\n";
    return new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`timeout waiting for ${method}`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v as R);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.socket.write(line, "utf8");
    });
  }

  close(): void {
    this.closed = true;
    this.socket.destroy();
  }
}

export async function callEndpoint<R = unknown>(
  endpoint: string,
  method: string,
  params: Record<string, unknown> = {},
  opts: { hello?: { method: string; params: Record<string, unknown> }; timeoutMs?: number } = {},
): Promise<R> {
  const client = await LineRpcClient.connect(endpoint, opts.timeoutMs ?? 5000);
  try {
    if (opts.hello) {
      await client.call(opts.hello.method, opts.hello.params, opts.timeoutMs ?? 5000);
    }
    return await client.call<R>(method, params, opts.timeoutMs ?? 30_000);
  } finally {
    client.close();
  }
}

export async function waitForCoreReady(coreEP: string, bootProc: { exited(): boolean; stdout(): string; stderr(): string }, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  while (Date.now() < deadline) {
    if (bootProc.exited()) {
      throw new Error(`trellis-boot exited early.\nstdout:\n${bootProc.stdout()}\nstderr:\n${bootProc.stderr()}`);
    }
    try {
      await callEndpoint(coreEP, "health.ping", {}, {
        hello: { method: "core.hello", params: { client_version: "0.1.0", api: ["core.v1"] } },
        timeoutMs: 2000,
      });
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error(`core not ready on ${coreEP} after ${timeoutMs}ms: ${String(lastErr)}`);
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  events: Array<Record<string, unknown>>;
}

export function runCli(
  nodeExe: string,
  cliMain: string,
  auxEP: string,
  args: string[],
  opts: { timeoutMs?: number; onJsonLine?: (ev: Record<string, unknown>, proc: ChildProcess) => void } = {},
): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(nodeExe, [cliMain, ...args], {
      env: { ...process.env, TRELLIS_AUX_SOCKET: auxEP },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    const events: Array<Record<string, unknown>> = [];
    let lineBuf = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`trellis CLI timed out (${args.join(" ")})`));
    }, opts.timeoutMs ?? 120_000);

    child.stdout.on("data", (chunk: Buffer) => {
      outChunks.push(chunk);
      lineBuf += chunk.toString("utf8");
      let nl: number;
      while ((nl = lineBuf.indexOf("\n")) !== -1) {
        const line = lineBuf.slice(0, nl).trim();
        lineBuf = lineBuf.slice(nl + 1);
        if (!line.startsWith("{")) continue;
        try {
          const parsed = JSON.parse(line) as Record<string, unknown>;
          events.push(parsed);
          opts.onJsonLine?.(parsed, child);
        } catch {
          // ignore non-json
        }
      }
    });
    child.stderr.on("data", (chunk: Buffer) => errChunks.push(chunk));
    child.once("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (lineBuf.trim().startsWith("{")) {
        try {
          const parsed = JSON.parse(lineBuf.trim()) as Record<string, unknown>;
          events.push(parsed);
          opts.onJsonLine?.(parsed, child);
        } catch {
          // ignore
        }
      }
      resolve({
        code: code ?? 1,
        stdout: Buffer.concat(outChunks).toString("utf8"),
        stderr: Buffer.concat(errChunks).toString("utf8"),
        events,
      });
    });
  });
}
