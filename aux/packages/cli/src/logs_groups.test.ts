// Tests for `trellis logs --grouped` (v1.1.1 D8).

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { LogRing, createLogger, fileSink } from "../../aux-sdk/src/log.ts";
import { createLogTailHandler } from "../../aux-node/src/logtail.ts";
import type { CliIO } from "./chat.ts";
import { LOG_TAIL_KIND, LOG_TAIL_METHOD, parseLogsArgs, planLogs, type FleetCaller } from "./logs.ts";

const T0 = Date.parse("2026-11-23T09:12:00.000Z");

function makeIo(json = false) {
  const out: string[] = [];
  const err: string[] = [];
  const io: CliIO = {
    stdout: { write: (s: string) => out.push(s) },
    stderr: { write: (s: string) => err.push(s) },
    color: false,
    json,
  };
  return { io, out: () => out.join(""), err: () => err.join("") };
}

test("parseLogsArgs accepts --grouped", () => {
  assert.equal(parseLogsArgs(["--grouped"]).grouped, true);
  assert.equal(parseLogsArgs([]).grouped, undefined);
});

test("trellis logs --on m1 --grouped prints x200 with first/last HH:MM", async () => {
  const ring = new LogRing();
  let t = T0;
  const log = createLogger({ level: "debug", sinks: [ring.sink], now: () => new Date(t) });
  for (let i = 0; i < 200; i++) {
    t = T0 + i * 60_000;
    log.warn("fleet.lag", { component: "fleet", code: "E_LAG", message: `lag ${i}ms on req_${100000 + i}` });
  }
  const handler = createLogTailHandler(ring, { now: () => t });
  const peer: FleetCaller = {
    async call<T>(method: string, params?: unknown): Promise<T> {
      const p = params as Record<string, unknown>;
      assert.equal(method, LOG_TAIL_METHOD);
      assert.equal(p.kind, LOG_TAIL_KIND);
      assert.equal((p.payload as Record<string, unknown>).grouped, true);
      const reply = await handler(JSON.parse(JSON.stringify(p.payload)));
      return { reply: { kind: "log.tail.reply", payload: JSON.parse(JSON.stringify(reply)) } } as T;
    },
  };

  const o = makeIo();
  const plan = planLogs(["--on", "m1", "--grouped"], o.io);
  assert.equal(await plan.run(peer), 0);
  const lines = o.out().trimEnd().split("\n");
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^x200 .*WARN  fleet\.lag.*  \(first 09:12, last 12:31\)$/);
  assert.equal(o.err(), "");
});

test("trellis logs --grouped local file prints x14 (first 09:12, last 11:40) and --json outputs group objects", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-cli-logs-groups-"));
  try {
    const file = path.join(dir, "aux.jsonl");
    let t = T0;
    const log = createLogger({ level: "debug", sinks: [fileSink(file)], now: () => new Date(t) });
    const lastT = Date.parse("2026-11-23T11:40:00.000Z");
    for (let i = 0; i < 14; i++) {
      t = i === 13 ? lastT : T0 + i * 60_000;
      log.warn("tool.retry", { message: `retry ${i} for req_${200000 + i}` });
    }

    const o = makeIo();
    assert.equal(await planLogs(["--grouped"], o.io, { logFile: file, now: () => lastT }).run(), 0);
    assert.match(o.out().trimEnd(), /^x14 .*WARN  tool\.retry.*  \(first 09:12, last 11:40\)$/);

    const oj = makeIo(true);
    assert.equal(await planLogs(["--grouped", "--json"], oj.io, { logFile: file, now: () => lastT }).run(), 0);
    const parsed = JSON.parse(oj.out().trimEnd());
    assert.equal(parsed.count, 14);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
