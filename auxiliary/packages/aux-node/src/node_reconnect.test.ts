// D87 (Kheira v1.0.4): the aux survives a core restart. When the core pipe goes away the aux retries and
// reconnects to the restarted core (saying hello again on the new connection), or exits so the launcher
// restarts it; it never hangs on a dead pipe.
// Specification references: docs/spec/05-design.md section 2.2 (core.hello, health.ping);
// specs/002-m1-one-node/spec.md scenario 5 (missed beats trigger a restart).

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { startNode } from "./node.ts";
import type { FatalErrorInfo, LogEntry } from "./node.ts";

interface FakeCore {
  endpoint: string;
  hellos: number;
  pings: number;
  close: () => Promise<void>;
}

// A fake core that, like a freshly started core, only answers health.ping on a connection that said
// core.hello first. mode "silent" accepts the connection and never answers (a dead pipe).
async function listenFakeCore(endpoint: string, mode: "strict" | "silent"): Promise<FakeCore> {
  const conns = new Set<net.Socket>();
  const core: FakeCore = { endpoint, hellos: 0, pings: 0, close: async () => {} };
  const server = net.createServer((socket) => {
    conns.add(socket);
    socket.on("close", () => conns.delete(socket));
    socket.on("error", () => {});
    let said = false;
    let buf = "";
    socket.on("data", (chunk: Buffer) => {
      buf += chunk.toString("utf8");
      let i: number;
      while ((i = buf.indexOf("\n")) !== -1) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        if (!line || mode === "silent") continue;
        const req = JSON.parse(line) as { id: string; method: string };
        const reply = (result: unknown): void => {
          socket.write(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }) + "\n");
        };
        if (req.method === "core.hello") {
          said = true;
          core.hellos += 1;
          reply({ core_version: "t", node_id: "n", role: "minion", principal: "aux" });
        } else if (req.method === "health.ping" && said) {
          core.pings += 1;
          reply({ ok: true });
        } else {
          socket.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32000, message: "hello first", data: { code: "E_UNAVAILABLE", message: "hello first", retryable: true } },
            }) + "\n",
          );
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => resolve());
  });
  core.close = async () => {
    for (const c of conns) c.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };
  return core;
}

function tempEndpoint(): { endpoint: string; cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-aux-reconnect-"));
  const endpoint =
    process.platform === "win32" ? `\\\\.\\pipe\\trellis-reconnect-${process.pid}-${Date.now()}` : path.join(dir, "core.sock");
  return { endpoint, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

async function until(pred: () => boolean, ms = 10000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out after ${ms}ms`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("aux reconnects to a restarted core and says hello again on the new connection", async () => {
  const { endpoint, cleanup } = tempEndpoint();
  const logs: LogEntry[] = [];
  let fatal: FatalErrorInfo | null = null;
  let first = await listenFakeCore(endpoint, "strict");
  const node = startNode({
    socket: endpoint,
    intervalMs: 20,
    initialBackoffMs: 20,
    maxBackoffMs: 100,
    maxConsecutiveFailures: 5,
    callTimeoutMs: 500,
    log: (e) => logs.push(e),
    onFatal: (i) => {
      fatal = i;
    },
  });
  let second: FakeCore | null = null;
  try {
    await until(() => first.pings >= 2);
    await first.close(); // the core goes away ...
    await new Promise((r) => setTimeout(r, 60));
    second = await listenFakeCore(endpoint, "strict"); // ... and comes back as a new process
    await until(() => (second?.pings ?? 0) >= 2);
    assert.equal(fatal, null, "the aux must not give up while the core comes back");
    assert.ok((second?.hellos ?? 0) >= 1, "new connection must start with core.hello");
    assert.equal(node.health().state, "ok");
  } finally {
    await node.stop();
    await first.close().catch(() => {});
    await second?.close();
    cleanup();
  }
});

test("aux exits (fatal) instead of hanging when the core pipe answers nothing", async () => {
  const { endpoint, cleanup } = tempEndpoint();
  const core = await listenFakeCore(endpoint, "silent");
  let fatal: FatalErrorInfo | null = null;
  const t0 = Date.now();
  const node = startNode({
    socket: endpoint,
    intervalMs: 20,
    initialBackoffMs: 10,
    maxBackoffMs: 20,
    maxConsecutiveFailures: 3,
    callTimeoutMs: 100,
    log: () => {},
    onFatal: (i) => {
      fatal = i;
    },
  });
  try {
    await until(() => fatal !== null, 5000);
    assert.equal((fatal as FatalErrorInfo | null)?.exitCode, 3);
    assert.ok(Date.now() - t0 < 4000, "must give up quickly, not hang");
  } finally {
    await node.stop();
    await core.close();
    cleanup();
  }
});
