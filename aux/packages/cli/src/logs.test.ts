// Tests for `trellis logs` (card T103 step 3; PRD E18-S06; design section 4 row log.tail): a round trip over a
// fake core whose fleet.request routes log.tail to the real minion handler (aux-node logtail.ts), local reads of
// the node's JSON-lines file, and argument errors. It also runs the aux log lint, so the card's accept command
// enforces it while the aux-sdk test script runs index.test.ts only.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { LogRing, createLogger, fileSink, lintLogCalls, type LogSink } from "../../aux-sdk/src/log.ts";
import { createLogTailHandler } from "../../aux-node/src/logtail.ts";
import type { CliIO } from "./chat.ts";
import { LOG_TAIL_KIND, LOG_TAIL_METHOD, parseLogsArgs, planLogs, resolveLogFile, type FleetCaller } from "./logs.ts";
import { UsageError } from "./verbs.ts";

const T0 = Date.parse("2026-11-23T10:00:00.000Z");

function io(json = false) {
  const out: string[] = [];
  const err: string[] = [];
  const v: CliIO = { stdout: { write: (s: string) => out.push(s) }, stderr: { write: (s: string) => err.push(s) }, color: false, json };
  return { io: v, out: () => out.join(""), err: () => err.join("") };
}

function seed(sinks: LogSink[]) {
  let t = T0;
  const log = createLogger({ level: "debug", sinks, now: () => new Date(t) });
  log.debug("d.boot");
  t += 60_000;
  log.info("fleet.connected", { node_id: "m1" });
  t += 20 * 60_000;
  log.warn("fleet.lag", { outbox_depth: 4, text: "user words" });
  t += 60_000;
  log.error("fleet.dial_failed", { err: new Error("dial overlord", { cause: new Error("connect ECONNREFUSED") }) });
  return t;
}

/** A fake core: fleet.request(log.tail) to minion m1 runs the real handler, as the fleet channel would. */
function fakeCore(now: number) {
  const ring = new LogRing();
  seed([ring.sink]);
  const handler = createLogTailHandler(ring, { now: () => now });
  const calls: { method: string; params: Record<string, unknown> }[] = [];
  const peer: FleetCaller = {
    async call<T>(method: string, params?: unknown): Promise<T> {
      const p = params as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method !== LOG_TAIL_METHOD || p.kind !== LOG_TAIL_KIND) throw new Error("unexpected " + method);
      if (p.to !== "m1") throw Object.assign(new Error("no such node " + String(p.to)), { code: "E_NOT_FOUND" });
      // The envelope payload crosses the wire as JSON, like the core's json.RawMessage.
      const reply = await handler(JSON.parse(JSON.stringify(p.payload)));
      return { reply: { kind: "log.tail.reply", payload: JSON.parse(JSON.stringify(reply)) } } as T;
    },
  };
  return { peer, calls };
}

test("--on round trip: log.tail over fleet.request prints the minion's lines", async () => {
  const now = seed([]);
  const core = fakeCore(now);
  const o = io();
  const plan = planLogs(["--on", "m1", "--since", "10m", "--level", "info"], o.io);
  assert.equal(plan.remote, true);
  assert.equal(await plan.run(core.peer), 0);
  assert.deepEqual(core.calls[0].params, { kind: "log.tail", to: "m1", payload: { level: "info", since: "10m" }, timeout_ms: 10_000 });
  const lines = o.out().trimEnd().split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0], /^2026-11-23T10:21:00.000Z WARN  fleet.lag outbox_depth=4 refused=\["text"\]$/);
  assert.match(lines[1], /ERROR fleet.dial_failed err=.*connect ECONNREFUSED/);
  assert.equal(o.out().includes("user words"), false);
  assert.equal(o.err(), "");
});

test("--on --json prints raw records; --level debug includes everything", async () => {
  const now = seed([]);
  const core = fakeCore(now);
  const o = io();
  assert.equal(await planLogs(["--on", "m1", "--level", "debug", "--json"], o.io).run(core.peer), 0);
  const recs = o.out().trimEnd().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(recs.map((r) => r.msg), ["d.boot", "fleet.connected", "fleet.lag", "fleet.dial_failed"]);
  assert.equal(recs[3].err.chain.length, 2);
});

test("--on errors: unknown minion and a minion-side bad request exit 1 with a message", async () => {
  const core = fakeCore(T0);
  const o = io();
  assert.equal(await planLogs(["--on", "ghost"], o.io).run(core.peer), 1);
  assert.match(o.err(), /ghost: E_NOT_FOUND: no such node ghost/);

  const bad: FleetCaller = {
    async call<T>(): Promise<T> {
      return { reply: { payload: { lines: [], error: { code: "E_BAD_REQUEST", message: "bad since" } } } } as T;
    },
  };
  const o2 = io();
  assert.equal(await planLogs(["--on", "m1"], o2.io).run(bad), 1);
  assert.match(o2.err(), /m1: E_BAD_REQUEST: bad since/);
});

test("local without --on reads the node's log file", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-cli-logs-"));
  const file = path.join(dir, "aux.jsonl");
  const now = seed([fileSink(file)]);
  const o = io();
  const plan = planLogs(["--level", "warn", "--limit", "1"], o.io, { logFile: file, now: () => now });
  assert.equal(plan.remote, false);
  assert.equal(await plan.run(), 0);
  assert.match(o.out(), /^2026-11-23T10:22:00.000Z ERROR fleet.dial_failed /);
  assert.equal(o.out().trimEnd().split("\n").length, 1);

  const o2 = io(true);
  assert.equal(await planLogs(["--since", "30m"], o2.io, { logFile: file, now: () => now }).run(), 0);
  assert.deepEqual(o2.out().trimEnd().split("\n").map((l) => JSON.parse(l).msg), ["fleet.connected", "fleet.lag", "fleet.dial_failed"]);

  const o3 = io();
  assert.equal(await planLogs([], o3.io, { logFile: path.join(dir, "none.jsonl") }).run(), 0);
  assert.equal(o3.out(), "");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("argument errors are usage errors", () => {
  for (const argv of [["--level", "loud"], ["--since", "soon"], ["--limit", "0"], ["--on", ""], ["--bogus"], ["extra"]]) {
    assert.throws(() => parseLogsArgs(argv), UsageError, argv.join(" "));
  }
  assert.deepEqual(parseLogsArgs(["--on", "m2", "--since", "1h"]), { on: "m2", since: "1h", level: "info", json: false });
  assert.equal(resolveLogFile({ TRELLIS_LOG_FILE: "/tmp/x.jsonl" }, "linux"), "/tmp/x.jsonl");
  assert.equal(resolveLogFile({}, "win32"), "C:\\ProgramData\\Trellis\\logs\\aux.jsonl");
});

test("aux log lint: no logger call at INFO+ carries a user-content field", () => {
  const packages = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const roots = fs.readdirSync(packages).map((d) => path.join(packages, d, "src")).filter((p) => fs.existsSync(p));
  assert.deepEqual(lintLogCalls(roots).map((f) => `${path.relative(packages, f.file)}:${f.line} ${f.field}`), []);
});
