import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { DEFAULT_MEM_METER_INTERVAL_MS, startMemMeter } from "./mem_meter.ts";

test("emits one mem line at start and one after 5 min; rpc_top lists busiest method first and counters reset", () => {
  assert.equal(DEFAULT_MEM_METER_INTERVAL_MS, 5 * 60 * 1000);

  let nowMs = 1_700_000_000_000;
  let intervalCb: (() => void) | undefined;
  let clearedHandle: unknown;
  const fakeHandle = { id: 1 } as unknown as ReturnType<typeof setInterval>;

  const setIntervalFn = (fn: () => void, _ms: number): ReturnType<typeof setInterval> => {
    intervalCb = fn;
    return fakeHandle;
  };
  const clearIntervalFn = (h: ReturnType<typeof setInterval>): void => {
    clearedHandle = h;
    intervalCb = undefined;
  };

  const memoryUsage = (): NodeJS.MemoryUsage => ({
    rss: 100 * 1024 * 1024,
    heapTotal: 60 * 1024 * 1024,
    heapUsed: 40 * 1024 * 1024,
    external: 5 * 1024 * 1024,
    arrayBuffers: 2 * 1024 * 1024,
  });

  const cpuUsage = (prev?: NodeJS.CpuUsage): NodeJS.CpuUsage =>
    prev ? { user: 150_000, system: 50_000 } : { user: 1_000_000, system: 500_000 };

  const eventLoopUtilization = () => ({ idle: 900, active: 100, utilization: 0.1 });

  let rpcStats = new Map<string, { calls: number; rxBytes: number }>();
  const statsCalls: Array<boolean | undefined> = [];
  const fakeClient = {
    stats(reset?: boolean): Map<string, { calls: number; rxBytes: number }> {
      statsCalls.push(reset);
      const snapshot = new Map(rpcStats);
      if (reset) {
        rpcStats = new Map();
      }
      return snapshot;
    },
  };

  const emitted: Array<Record<string, unknown>> = [];
  const handle = startMemMeter({
    proc: "aux-node",
    client: fakeClient,
    emit: (rec) => emitted.push(rec),
    now: () => nowMs,
    setIntervalFn,
    clearIntervalFn,
    memoryUsage,
    cpuUsage,
    eventLoopUtilization,
  });

  assert.equal(emitted.length, 1);
  const first = emitted[0]!;
  assert.equal(first.level, "info");
  assert.equal(first.msg, "mem");
  assert.equal(first.proc, "aux-node");
  for (const key of [
    "rss_mb",
    "heap_mb",
    "sys_mb",
    "heap_used_mb",
    "heap_total_mb",
    "external_mb",
    "array_buffers_mb",
    "cpu_pct",
    "elu",
    "rpc_per_min",
  ]) {
    assert.equal(typeof first[key], "number", `expected numeric field ${key}`);
    assert.ok(Number.isFinite(first[key] as number), `expected finite number for ${key}`);
  }
  assert.deepEqual(first.rpc_top, []);

  rpcStats = new Map([
    ["ledger.append", { calls: 120, rxBytes: 12288 }],
    ["health.ping", { calls: 60, rxBytes: 3072 }],
    ["policy.decide", { calls: 30, rxBytes: 4096 }],
    ["ledger.read", { calls: 15, rxBytes: 8192 }],
    ["core.hello", { calls: 5, rxBytes: 512 }],
    ["ledger.head", { calls: 2, rxBytes: 256 }],
  ]);

  nowMs += 300_000;
  assert.ok(intervalCb, "expected interval callback to be registered");
  intervalCb();

  assert.equal(emitted.length, 2);
  const second = emitted[1]!;
  assert.equal(second.rpc_per_min, 46.4);
  assert.ok(Array.isArray(second.rpc_top));
  const rpcTop = second.rpc_top as string[];
  assert.equal(rpcTop.length, 5);
  assert.ok(
    rpcTop[0]!.startsWith("ledger.append:120:") && rpcTop[0]!.includes("kB"),
    `unexpected top entry: ${rpcTop[0]}`,
  );
  assert.ok(!rpcTop.some((entry) => entry.startsWith("ledger.head:")));
  assert.ok(statsCalls.includes(true));

  nowMs += 300_000;
  intervalCb();

  assert.equal(emitted.length, 3);
  const third = emitted[2]!;
  assert.equal(third.rpc_per_min, 0);
  assert.deepEqual(third.rpc_top, []);

  handle.stop();
  assert.equal(clearedHandle, fakeHandle);
  assert.equal(intervalCb, undefined);
  assert.equal(emitted.length, 3);
});

test("CoreClient.stats() counts calls and received bytes per method and resets on stats(true)", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mem-meter-"));
  const sockPath = path.join(dir, "core.sock");

  const server = net.createServer((socket) => {
    let buf = "";
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      let nl = buf.indexOf("\n");
      while (nl !== -1) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.length > 0) {
          const req = JSON.parse(line) as { id: string | number };
          socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } })}\n`);
        }
        nl = buf.indexOf("\n");
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(sockPath, resolve));
  const client = new CoreClient({ endpoint: sockPath });

  t.after(async () => {
    await client.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  await client.healthPing({ node_id: "n1" });
  await client.healthPing({ node_id: "n1" });
  await client.ledgerHead();

  const s1 = client.stats(true);
  assert.equal(s1.get("health.ping")?.calls, 2);
  assert.ok((s1.get("health.ping")?.rxBytes ?? 0) > 0);
  assert.equal(s1.get("ledger.head")?.calls, 1);
  assert.ok((s1.get("ledger.head")?.rxBytes ?? 0) > 0);

  const s2 = client.stats();
  assert.equal(s2.size, 0);
});
