// Tests for @trellis/aux-node service loop, health state, backoff resilience, and main.ts CLI.
// Specification references:
// - docs/spec/03-architecture.md section 3.1 (line 85, trellis-aux process table row)
// - specs/002-m1-one-node/spec.md scenarios 2 and 5
// - docs/spec/05-design.md section 2.1 & 2.2 (core.hello, health.ping over Unix socket / named pipe)

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { computeBackoffMs, startNode } from "./node.ts";
import type { LogEntry, NodeHealth } from "./node.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MAIN_PATH = path.join(THIS_DIR, "main.ts");

interface FakeRpcRequest {
  jsonrpc: string;
  id: string;
  request_id?: string;
  method: string;
  params?: Record<string, unknown>;
}

interface FakeCoreServer {
  endpoint: string;
  requests: FakeRpcRequest[];
  close: () => Promise<void>;
}

let pipeCounter = 0;

async function startFakeCoreServer(
  onRequest: (
    req: FakeRpcRequest,
    socket: net.Socket,
    meta: { requestIndex: number },
  ) => void | Promise<void>,
): Promise<FakeCoreServer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-node-"));
  const endpoint =
    process.platform === "win32"
      ? `\\\\.\\pipe\\trellis-test-aux-node-${process.pid}-${++pipeCounter}`
      : path.join(tmpDir, "core.sock");

  const requests: FakeRpcRequest[] = [];
  const connections = new Set<net.Socket>();
  const handlerErrors: unknown[] = [];

  const server = net.createServer((socket) => {
    connections.add(socket);
    socket.on("close", () => connections.delete(socket));
    socket.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "ECONNRESET" && err.code !== "EPIPE") {
        handlerErrors.push(err);
      }
    });

    let rxBuf = Buffer.alloc(0);
    socket.on("data", (chunk: Buffer) => {
      rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
      let nlIndex: number;
      while ((nlIndex = rxBuf.indexOf(0x0a)) !== -1) {
        const line = rxBuf.subarray(0, nlIndex).toString("utf8");
        rxBuf = rxBuf.subarray(nlIndex + 1);
        if (line.length === 0) continue;

        const parsed = JSON.parse(line) as FakeRpcRequest;
        const reqIndex = requests.length;
        requests.push(parsed);

        Promise.resolve()
          .then(() => onRequest(parsed, socket, { requestIndex: reqIndex }))
          .catch((err: unknown) => {
            handlerErrors.push(err);
            socket.destroy();
          });
      }
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const close = async (): Promise<void> => {
    for (const conn of connections) {
      conn.destroy();
    }
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    fs.rmSync(tmpDir, { recursive: true, force: true });
    if (handlerErrors.length > 0) {
      throw handlerErrors[0];
    }
  };

  return { endpoint, requests, close };
}

function sendRpcResult(socket: net.Socket, id: string, result: unknown): void {
  socket.write(JSON.stringify({ jsonrpc: "2.0", id, result }) + "\n", "utf8");
}

function sendRpcError(socket: net.Socket, id: string, code: string, message: string): void {
  socket.write(
    JSON.stringify({
      jsonrpc: "2.0",
      id,
      error: {
        code: -32000,
        message,
        data: { code, message, retryable: true },
      },
    }) + "\n",
    "utf8",
  );
}

async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 20000, // spawned main.ts takes 5-7 s to start under heavy load
  pollMs = 10,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() >= deadline) {
      throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

function assertValidStderrJsonLines(stderrText: string): LogEntry[] {
  const lines = stderrText
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  assert.ok(lines.length > 0, "expected at least one JSON log line on stderr");
  const parsed: LogEntry[] = [];
  for (const line of lines) {
    const obj = JSON.parse(line) as LogEntry;
    assert.equal(typeof obj.ts, "string", "log line must have string ts");
    assert.ok(!Number.isNaN(Date.parse(obj.ts)), "log ts must parse as ISO date");
    assert.ok(
      obj.level === "info" || obj.level === "warn" || obj.level === "error",
      `unexpected log level: ${String(obj.level)}`,
    );
    assert.equal(typeof obj.msg, "string", "log line must have string msg");
    parsed.push(obj);
  }
  return parsed;
}

test("computeBackoffMs doubles from 250ms and caps at 5000ms", () => {
  assert.equal(computeBackoffMs(1), 250);
  assert.equal(computeBackoffMs(2), 500);
  assert.equal(computeBackoffMs(3), 1000);
  assert.equal(computeBackoffMs(4), 2000);
  assert.equal(computeBackoffMs(5), 4000);
  assert.equal(computeBackoffMs(6), 5000);
  assert.equal(computeBackoffMs(7), 5000);
});

test("startNode connects, calls core.hello then health.ping, updates health, and stops cleanly", async () => {
  const logs: LogEntry[] = [];
  let readyCalls = 0;

  const srv = await startFakeCoreServer((req, socket) => {
    if (req.method === "core.hello") {
      assert.deepEqual(req.params?.api, ["core.v1"]);
      sendRpcResult(socket, req.id, {
        core_version: "0.1.0",
        api_versions: ["core.v1"],
        node_id: "n-test",
        role: "minion",
        principal: "aux",
      });
      return;
    }
    if (req.method === "health.ping") {
      sendRpcResult(socket, req.id, { ok: true });
      return;
    }
    sendRpcError(socket, req.id, "E_NOT_FOUND", `unexpected method ${req.method}`);
  });

  const node = startNode({
    socket: srv.endpoint,
    intervalMs: 20,
    onReady: () => {
      readyCalls++;
    },
    log: (entry) => logs.push(entry),
  });

  try {
    const initial: NodeHealth = node.health();
    assert.equal(initial.state, "starting");
    assert.equal(initial.beats, 0);
    assert.equal(initial.lastBeatAt, null);
    assert.equal(initial.failures, 0);

    await waitForCondition(() => node.health().beats >= 3);

    const healthy = node.health();
    assert.equal(healthy.state, "ok");
    assert.ok(healthy.beats >= 3);
    assert.equal(healthy.failures, 0);
    assert.ok(healthy.lastBeatAt !== null && !Number.isNaN(Date.parse(healthy.lastBeatAt)));
    assert.equal(readyCalls, 1);

    assert.equal(srv.requests[0]?.method, "core.hello");
    const pings = srv.requests.filter((r) => r.method === "health.ping");
    assert.ok(pings.length >= 3);
    for (let i = 1; i < pings.length; i++) {
      assert.ok(
        Number(pings[i].params?.loop_seq) > Number(pings[i - 1].params?.loop_seq),
        "loop_seq must increase monotonically",
      );
    }
  } finally {
    await node.stop();
    await srv.close();
  }
});

test("startNode enters degraded state after failed ping and recovers on subsequent ok ping", async () => {
  let pingAttempt = 0;
  let sawDegraded = false;
  let sawRecovered = false;
  const logs: LogEntry[] = [];

  const srv = await startFakeCoreServer((req, socket) => {
    if (req.method === "core.hello") {
      sendRpcResult(socket, req.id, {
        core_version: "0.1.0",
        api_versions: ["core.v1"],
        node_id: "n-test",
        role: "minion",
        principal: "aux",
      });
      return;
    }
    if (req.method === "health.ping") {
      pingAttempt++;
      if (pingAttempt === 2) {
        sendRpcError(socket, req.id, "E_UNAVAILABLE", "temporary failure");
        return;
      }
      sendRpcResult(socket, req.id, { ok: true });
      return;
    }
    sendRpcError(socket, req.id, "E_NOT_FOUND", `unexpected method ${req.method}`);
  });

  const node = startNode({
    socket: srv.endpoint,
    intervalMs: 20,
    initialBackoffMs: 25,
    maxBackoffMs: 100,
    log: (entry) => logs.push(entry),
  });

  try {
    await waitForCondition(() => {
      const h = node.health();
      if (h.state === "degraded" && h.failures === 1) {
        sawDegraded = true;
      }
      if (sawDegraded && h.state === "ok" && h.failures === 0 && h.beats >= 2) {
        sawRecovered = true;
        return true;
      }
      return false;
    });

    assert.equal(sawDegraded, true);
    assert.equal(sawRecovered, true);
    assert.ok(logs.some((l) => l.level === "warn"));
  } finally {
    await node.stop();
    await srv.close();
  }
});

test("main.ts emits READY on stdout, JSON logs on stderr, and exits 0 on SIGTERM", async () => {
  const srv = await startFakeCoreServer((req, socket) => {
    if (req.method === "core.hello") {
      sendRpcResult(socket, req.id, {
        core_version: "0.1.0",
        api_versions: ["core.v1"],
        node_id: "n-test",
        role: "minion",
        principal: "aux",
      });
      return;
    }
    if (req.method === "health.ping") {
      sendRpcResult(socket, req.id, { ok: true });
      return;
    }
    if (req.method === "ledger.read") {
      sendRpcResult(socket, req.id, { events: [] });
      return;
    }
    sendRpcError(socket, req.id, "E_NOT_FOUND", `unexpected method ${req.method}`);
  });

  const winState = process.platform === "win32" ? fs.mkdtempSync(path.join(os.tmpdir(), "trellis-node-state-")) : undefined;
  const child = spawn(
    process.execPath,
    [MAIN_PATH, "--socket", srv.endpoint, "--interval-ms", "20"],
    {
      ...(winState ? { env: { ...process.env, TRELLIS_AUX_STATE: winState } } : {}),
      stdio: ["pipe", "pipe", "pipe"],
    },
  );

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    stdout += d;
  });
  child.stderr.on("data", (d: string) => {
    stderr += d;
  });

  try {
    await waitForCondition(
      () =>
        stdout === "READY\n" &&
        srv.requests.filter((r) => r.method === "health.ping").length >= 3,
    );

    if (process.platform === "win32") {
      child.stdin.end();
    } else {
      child.kill("SIGTERM");
    }

    const exitResult = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
      (resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("child did not exit within 20s")), 20000);
        child.once("close", (code, signal) => {
          clearTimeout(timer);
          resolve({ code, signal });
        });
      },
    );

    assert.equal(exitResult.code, 0);
    assert.equal(exitResult.signal, null);
    assert.equal(stdout, "READY\n", "stdout must contain only READY\\n");
    const parsedLogs = assertValidStderrJsonLines(stderr);
    assert.ok(parsedLogs.some((l) => l.msg.includes("ready")));
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
    await srv.close();
    if (winState) fs.rmSync(winState, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("main.ts exits with code 3 after 3 consecutive failed beats", async () => {
  let pingCount = 0;
  const srv = await startFakeCoreServer((req, socket) => {
    if (req.method === "core.hello") {
      sendRpcResult(socket, req.id, {
        core_version: "0.1.0",
        api_versions: ["core.v1"],
        node_id: "n-test",
        role: "minion",
        principal: "aux",
      });
      return;
    }
    if (req.method === "health.ping") {
      pingCount++;
      if (pingCount === 1) {
        sendRpcResult(socket, req.id, { ok: true });
      } else {
        sendRpcError(socket, req.id, "E_UNAVAILABLE", "core overloaded");
      }
      return;
    }
    if (req.method === "ledger.read") {
      sendRpcResult(socket, req.id, { events: [] });
      return;
    }
    sendRpcError(socket, req.id, "E_NOT_FOUND", `unexpected method ${req.method}`);
  });

  const winState = process.platform === "win32" ? fs.mkdtempSync(path.join(os.tmpdir(), "trellis-node-state-")) : undefined;
  const child = spawn(
    process.execPath,
    [MAIN_PATH, "--socket", srv.endpoint, "--interval-ms", "20"],
    {
      ...(winState ? { env: { ...process.env, TRELLIS_AUX_STATE: winState } } : {}),
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let stdout = "";
  let stderr = "";
  let readyAt: number | null = null;
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stdout.on("data", (d: string) => {
    stdout += d;
    if (readyAt === null && stdout === "READY\n") {
      readyAt = Date.now();
    }
  });
  child.stderr.on("data", (d: string) => {
    stderr += d;
  });

  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null; exitedAt: number }>(
    (resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`child did not exit 3 within 20s (stderr=${stderr})`)),
        20000,
      );
      child.once("close", (code, signal) => {
        clearTimeout(timer);
        resolve({ code, signal, exitedAt: Date.now() });
      });
    },
  );

  try {
    const exitResult = await exitPromise;

    assert.ok(readyAt !== null, "expected READY\\n before exit");
    assert.ok(
      exitResult.exitedAt - readyAt < 2000,
      `expected exit 3 within 2s after READY, took ${exitResult.exitedAt - readyAt}ms`,
    );
    assert.equal(exitResult.code, 3);
    assert.equal(exitResult.signal, null);
    assert.equal(stdout, "READY\n");
    assert.equal(pingCount, 4, "1 initial ok ping + 3 consecutive failed pings");
    const parsedLogs = assertValidStderrJsonLines(stderr);
    assert.ok(parsedLogs.some((l) => l.level === "error" && l.exit_code === 3));
  } finally {
    if (child.exitCode === null) {
      child.kill("SIGKILL");
    }
    await srv.close();
    if (winState) fs.rmSync(winState, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test("main.ts uses TRELLIS_CORE_SOCKET env fallback and fails cleanly when socket is missing", async () => {
  const srv = await startFakeCoreServer((req, socket) => {
    if (req.method === "core.hello") {
      sendRpcResult(socket, req.id, {
        core_version: "0.1.0",
        api_versions: ["core.v1"],
        node_id: "n-test",
        role: "minion",
        principal: "aux",
      });
      return;
    }
    if (req.method === "health.ping") {
      sendRpcResult(socket, req.id, { ok: true });
      return;
    }
    if (req.method === "ledger.read") {
      sendRpcResult(socket, req.id, { events: [] });
      return;
    }
    sendRpcError(socket, req.id, "E_NOT_FOUND", `unexpected method ${req.method}`);
  });

  const winState = process.platform === "win32" ? fs.mkdtempSync(path.join(os.tmpdir(), "trellis-node-state-")) : undefined;
  const envChild = spawn(process.execPath, [MAIN_PATH, "--interval-ms", "20"], {
    env: {
      ...process.env,
      TRELLIS_CORE_SOCKET: srv.endpoint,
      ...(winState ? { TRELLIS_AUX_STATE: winState } : {}),
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  let envStdout = "";
  let envStderr = "";
  envChild.stdout.setEncoding("utf8");
  envChild.stderr.setEncoding("utf8");
  envChild.stdout.on("data", (d: string) => {
    envStdout += d;
  });
  envChild.stderr.on("data", (d: string) => {
    envStderr += d;
  });

  try {
    await waitForCondition(() => envStdout === "READY\n");
    if (process.platform === "win32") {
      envChild.stdin.end();
    } else {
      envChild.kill("SIGTERM");
    }
    const exitCode = await new Promise<number | null>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("envChild did not exit within 20s")), 20000);
      envChild.once("close", (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
    assert.equal(exitCode, 0);
    assert.equal(envStdout, "READY\n");
    assertValidStderrJsonLines(envStderr);
  } finally {
    if (envChild.exitCode === null) {
      envChild.kill("SIGKILL");
    }
    await srv.close();
    if (winState) fs.rmSync(winState, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }

  // Missing socket should exit non-zero, write nothing to stdout, and log JSON error to stderr.
  const badEnv = { ...process.env };
  delete badEnv.TRELLIS_CORE_SOCKET;
  const badChild = spawn(process.execPath, [MAIN_PATH], {
    env: badEnv,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let badStdout = "";
  let badStderr = "";
  badChild.stdout.setEncoding("utf8");
  badChild.stderr.setEncoding("utf8");
  badChild.stdout.on("data", (d: string) => {
    badStdout += d;
  });
  badChild.stderr.on("data", (d: string) => {
    badStderr += d;
  });

  const badExit = await new Promise<number | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("badChild did not exit within 20s")), 20000);
    badChild.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

  assert.notEqual(badExit, 0);
  assert.equal(badStdout, "");
  const badLogs = assertValidStderrJsonLines(badStderr);
  assert.ok(badLogs.some((l) => l.level === "error"));
});
