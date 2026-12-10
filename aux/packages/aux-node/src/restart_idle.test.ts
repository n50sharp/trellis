// D11 (v1.1.1): a restart waits until the machine is idle (no chat turn, no mission step, no background job), at most
// 30 minutes, then says plainly what still runs; "restart now" skips the wait. Never cuts a live chat turn.
import assert from "node:assert/strict";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { test } from "node:test";
import { BackgroundGate } from "./background_gate.ts";
import { createRestartHttpHandler, createToolRestartBridge, machineBusy } from "./restart.ts";
import { IDLE_CAP_MS } from "../../fleet/src/minion/update.ts";

function post(body: unknown): IncomingMessage {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  Object.assign(req, { url: "/ops/restart", method: "POST" });
  return req;
}

function reply() {
  const out: { status: number; body: any } = { status: 0, body: null };
  const res = {
    writeHead(status: number) {
      out.status = status;
      return res;
    },
    end(raw: string) {
      out.body = JSON.parse(raw);
    },
  } as unknown as ServerResponse;
  return { res, out };
}

function fakeTime() {
  const t = { now: 0, sleeps: 0 };
  return { t, now: () => t.now, sleep: async (ms: number) => { t.sleeps++; t.now += ms; } };
}

function core(t: { now: number }) {
  const calls: Array<{ method: string; params?: Record<string, unknown>; at: number }> = [];
  const coreCall = (async (method: string, params?: Record<string, unknown>) => {
    calls.push({ method, params, at: t.now });
    return { ok: true, target: params?.["target"] };
  }) as never;
  return { calls, coreCall };
}

test("machineBusy reads the background gate: a chat turn, a mission step, a background job", () => {
  const gate = new BackgroundGate({ settleMs: 0 });
  assert.deepEqual(machineBusy(gate), []);
  gate.onBusEvent({ agent: "main", turn_id: "t1", session_id: "s1", type: "turn_start" });
  assert.deepEqual(machineBusy(gate), ["a chat turn"]);
  gate.onBusEvent({ agent: "main", turn_id: "t1", session_id: "s1", type: "turn_end" });
  let step = true;
  gate.addBusy("mission", () => step);
  assert.deepEqual(machineBusy(gate), ["a mission step"]);
  step = false;
  const lease = gate.acquire("job:1");
  assert.ok(lease, "the gate is open, the job takes the slot");
  assert.deepEqual(machineBusy(gate), ["a background job"]);
  lease.release();
  assert.deepEqual(machineBusy(gate), []);
  gate.close();
});

test("a restart during a background job waits until the job ends, then restarts", async () => {
  const time = fakeTime();
  const { calls, coreCall } = core(time.t);
  const gate = new BackgroundGate({ settleMs: 0 });
  const lease = gate.acquire("job:1")!;
  const h = createRestartHttpHandler({
    coreCall,
    busy: () => {
      if (time.t.now >= 4_000) lease.release(); // the job ends after 4 s
      return machineBusy(gate);
    },
    now: time.now,
    sleep: time.sleep,
    pollMs: 1_000,
  });
  const { res, out } = reply();
  assert.equal(await h(post({ target: "aux" }), res), true);
  assert.equal(out.status, 200, JSON.stringify(out.body));
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.method, "node.restart");
  assert.ok(calls[0]!.at >= 4_000, `restarted at ${calls[0]!.at} ms, while the job still ran`);
  gate.close();
});

test("the 30 minute cap gives the plain line and does not restart", async () => {
  const time = fakeTime();
  const { calls, coreCall } = core(time.t);
  const h = createRestartHttpHandler({ coreCall, busy: () => ["a chat turn"], now: time.now, sleep: time.sleep, pollMs: 1_000 });
  const { res, out } = reply();
  await h(post({ target: "all" }), res);
  assert.equal(out.status, 409);
  assert.equal(out.body.message, "not restarted: a chat turn is running; say restart now to do it anyway");
  assert.deepEqual(out.body.running, ["a chat turn"]);
  assert.equal(calls.length, 0, "a live chat turn is never cut");
  assert.ok(time.t.now >= IDLE_CAP_MS && time.t.now < IDLE_CAP_MS + 5_000, `gave up at ${time.t.now} ms`);
});

test("restart now skips the wait", async () => {
  const time = fakeTime();
  const { calls, coreCall } = core(time.t);
  const h = createRestartHttpHandler({ coreCall, busy: () => ["a chat turn"], now: time.now, sleep: time.sleep });
  const { res, out } = reply();
  await h(post({ target: "aux", now: true }), res);
  assert.equal(out.status, 200);
  assert.equal(calls.length, 1);
  assert.equal(time.t.sleeps, 0);
});

test("a restart of another node is not held by this machine's work", async () => {
  const time = fakeTime();
  const { calls, coreCall } = core(time.t);
  const h = createRestartHttpHandler({ coreCall, busy: () => ["a chat turn"], now: time.now, sleep: time.sleep });
  const { res, out } = reply();
  await h(post({ target: "all", node: "n-other" }), res);
  assert.equal(out.status, 200);
  assert.equal(calls[0]!.params!["node"], "n-other");
  assert.equal(time.t.sleeps, 0);
});

test("the agent tool asked during its own turn: answers at once, restarts after the turn, never during it", async () => {
  const time = fakeTime();
  const { calls, coreCall } = core(time.t);
  let turnOpen = true;
  const lines: string[] = [];
  const bridge = createToolRestartBridge(coreCall, { busy: () => (turnOpen ? ["a chat turn"] : []), now: time.now, sleep: async (ms) => { await time.sleep(ms); if (time.t.now >= 3_000) turnOpen = false; }, pollMs: 1_000, notify: (l) => lines.push(l) });
  const r = await bridge({ target: "aux" });
  assert.equal(r.ok, true);
  assert.equal(calls.length, 0, "not restarted inside the turn");
  assert.match(String(r.message), /^Restarts when a chat turn ends \(at most 30 minutes\)\. Say restart now to do it anyway\.$/);
  for (let i = 0; i < 20 && calls.length === 0; i++) await new Promise((r2) => setImmediate(r2));
  assert.equal(calls.length, 1);
  assert.ok(calls[0]!.at >= 3_000);
  assert.deepEqual(lines, []);
});

test("the agent tool: the cap sends the plain line; now restarts at once", async () => {
  const time = fakeTime();
  const { calls, coreCall } = core(time.t);
  const lines: string[] = [];
  const bridge = createToolRestartBridge(coreCall, { busy: () => ["a mission step"], now: time.now, sleep: time.sleep, pollMs: 60_000, notify: (l) => lines.push(l) });
  await bridge({ target: "all" });
  for (let i = 0; i < 200 && lines.length === 0; i++) await new Promise((r2) => setImmediate(r2));
  assert.deepEqual(lines, ["not restarted: a mission step is running; say restart now to do it anyway"]);
  assert.equal(calls.length, 0);
  await bridge({ target: "all", now: true });
  assert.equal(calls.length, 1);
});
