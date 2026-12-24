// C17 (Kheira v1.1.0, docs/78-v110-design.md 6.3): the machine gate. Closed during any agent's turn, a mission step,
// a plan, an exploring pass and for 60 s after; bg.stop at once on turn_start; one job per machine across processes
// (claim file); the owner's load-guard rules with a fake CPU sampler. Prints MEMEVAL bg_stop_ms_p95 and bg_one_at_a_time.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { BackgroundGate, claimRun, releaseRun, type GateClock } from "./background_gate.ts";
import { skillRunnersBusy } from "./wire_services.ts";

class ManualClock implements GateClock {
  t = 1_000_000;
  timers: Array<{ at: number; fn: () => void; id: number }> = [];
  #id = 0;
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.#id;
    this.timers.push({ at: this.t + ms, fn, id });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== h);
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at);
      const next = this.timers[0];
      if (!next || next.at > end) break;
      this.timers.shift();
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
}

const ev = (type: string, agent = "overlord", turn = "t1"): { agent: string; turn_id: string; session_id: string; type: string } => ({
  agent,
  turn_id: turn,
  session_id: "s1",
  type,
});

function tmp(t: { after: (fn: () => void) => void }): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-gate-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test("the gate is closed during a turn and for 60 s after; the background agent's own turns do not count", () => {
  const clock = new ManualClock();
  const gate = new BackgroundGate({ clock });
  assert.equal(gate.isOpen(), false, "a fresh start waits one settle window");
  clock.advance(60_000);
  assert.equal(gate.isOpen(), true);

  gate.onBusEvent(ev("turn_start"));
  assert.equal(gate.isOpen(), false, "closed during a turn");
  clock.advance(120_000);
  assert.equal(gate.isOpen(), false, "still closed: the turn has not ended");
  gate.onBusEvent(ev("turn_end"));
  clock.advance(59_000);
  assert.equal(gate.isOpen(), false, "closed for 60 s after the turn");
  clock.advance(1_000);
  assert.equal(gate.isOpen(), true);

  gate.onBusEvent(ev("turn_start", "background", "bg1"));
  assert.equal(gate.isOpen(), true, "the background agent's turn does not close the gate");
  // an error ends a turn too
  gate.onBusEvent(ev("turn_start", "coder", "t2"));
  gate.onBusEvent(ev("error", "coder", "t2"));
  clock.advance(60_000);
  assert.equal(gate.isOpen(), true);
  gate.close();
});

test("the gate is closed during a mission step, a plan and an exploring pass, and for 60 s after each", () => {
  const clock = new ManualClock();
  const gate = new BackgroundGate({ clock });
  clock.advance(60_000);
  for (const source of ["mission", "plan", "learning"]) {
    let on = false;
    const off = gate.addBusy(source, () => on);
    assert.equal(gate.isOpen(), true, `${source}: open before`);
    on = true;
    assert.equal(gate.isOpen(), false, `${source}: closed while on`);
    assert.deepEqual(gate.busyReasons(), [source]);
    clock.advance(10_000);
    assert.equal(gate.isOpen(), false);
    on = false;
    clock.advance(59_000);
    assert.equal(gate.isOpen(), false, `${source}: closed in the settle window`);
    clock.advance(1_000);
    assert.equal(gate.isOpen(), true, `${source}: open 60 s after`);
    off();
  }
  gate.close();
});

test("bg.stop reaches the background side within 100 ms of turn_start; the lease aborts (MEMEVAL bg_stop_ms_p95)", () => {
  const gate = new BackgroundGate({ settleMs: 0 });
  const took: number[] = [];
  for (let i = 0; i < 40; i++) {
    const lease = gate.acquire("job:x");
    assert.ok(lease, "slot free and gate open");
    let stoppedAt = -1;
    const off = gate.onStop((reason, holder) => {
      assert.equal(reason, "turn_start");
      assert.equal(holder, "job:x");
      stoppedAt = performance.now();
    });
    const t0 = performance.now();
    gate.onBusEvent(ev("turn_start", "overlord", `t${i}`));
    assert.ok(stoppedAt >= 0, "the stop listener ran at once");
    assert.equal(lease.signal.aborted, true);
    assert.equal(lease.stoppedFor, "turn_start");
    took.push(stoppedAt - t0);
    off();
    lease.release();
    gate.onBusEvent(ev("turn_end", "overlord", `t${i}`));
  }
  took.sort((a, b) => a - b);
  const p95 = took[Math.ceil(took.length * 0.95) - 1]!;
  assert.ok(p95 < 100, `p95 ${p95} ms`);
  assert.ok(gate.stopLatencyP95() < 100);
  console.log(`MEMEVAL bg_stop_ms_p95=${p95.toFixed(3)}`);
  gate.close();
});

test("one job at a time across two background peers on one machine (claim file); a dead owner's claim is taken over", (t) => {
  const dir = tmp(t);
  const claim = path.join(dir, "job.claim");
  const a = new BackgroundGate({ settleMs: 0, claimFile: claim });
  const b = new BackgroundGate({ settleMs: 0, claimFile: claim });
  const la = a.acquire("job:1");
  assert.ok(la);
  assert.equal(a.acquire("job:2"), null, "the same process: the slot is held");
  assert.equal(b.acquire("job:3"), null, "the other peer: the claim is held");
  la.release();
  const lb = b.acquire("job:3");
  assert.ok(lb, "free again after release");
  assert.equal(a.acquire("job:4"), null);
  lb.release();
  console.log("MEMEVAL bg_one_at_a_time=1");

  // a claim left by a process that is gone (same host) is taken over at once
  fs.writeFileSync(claim, JSON.stringify({ pid: 2 ** 22 + 12345, host: os.hostname(), image: "old", holder: "job:dead" }));
  assert.equal(claimRun(claim, "job:5"), true);
  releaseRun(claim);
  // a claim of another host is taken over only when older than 1 h
  fs.writeFileSync(claim, JSON.stringify({ pid: 1, host: "other-host", image: "x", holder: "job:far" }));
  assert.equal(claimRun(claim, "job:6", 3_600_000), false);
  assert.equal(claimRun(claim, "job:6", 3_600_000, Date.now() + 2 * 3_600_000), true);
  releaseRun(claim);
  assert.equal(fs.existsSync(claim), false);
  a.close();
  b.close();
});

test("load rules with a fake sampler: wait at 70 %, stop above 85 % only when background uses > 30 %, resume below 70 %, 60 s cool-down, 30 min most wait", () => {
  const clock = new ManualClock();
  const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  const gate = new BackgroundGate({
    clock,
    sampler: () => null, // the test feeds samples itself
    topProcesses: async () => ["90.0 node", "20.0 chrome", "5.0 tailscaled", "1.0 sshd", "0.5 bash"],
    log: (_l, msg, fields) => logs.push({ msg, ...(fields ? { fields } : {}) }),
  });
  clock.advance(60_000);

  // 1. wait while the machine is at or above busy_pct
  gate.sample({ machinePct: 75, bgPct: 0 });
  assert.equal(gate.isOpen(), false, "machine at 75 %: wait");
  gate.sample({ machinePct: 65, bgPct: 0 });
  assert.equal(gate.isOpen(), true, "below 70 %: open");

  // 2. stop a running job above high_pct only when the background process is part of the load
  let lease = gate.acquire("job:a")!;
  gate.sample({ machinePct: 90, bgPct: 10 });
  assert.equal(lease.signal.aborted, false, "the load is someone else's: no stop");
  gate.sample({ machinePct: 90, bgPct: 40 });
  assert.equal(lease.signal.aborted, true, "90 % with the background at 40 % of a core: stop");
  assert.equal(lease.stoppedFor, "machine_load");
  lease.release();

  // 3. resume only below busy_pct
  gate.sample({ machinePct: 75, bgPct: 0 });
  assert.equal(gate.isOpen(), false, "held after a load stop while >= 70 %");
  gate.sample({ machinePct: 60, bgPct: 0 });
  assert.equal(gate.isOpen(), true, "resumed below 70 %");

  // 4. 60 s cool-down between a resume and the next stop
  lease = gate.acquire("job:b")!;
  clock.advance(20_000);
  gate.sample({ machinePct: 95, bgPct: 45 });
  assert.equal(lease.signal.aborted, false, "within 60 s of the resume: no stop");
  clock.advance(45_000);
  gate.sample({ machinePct: 95, bgPct: 45 });
  assert.equal(lease.signal.aborted, true, "after the cool-down: stop");
  lease.release();

  // 5. never kept waiting by load alone more than 30 min per idle window (a new window: after a turn)
  gate.onBusEvent(ev("turn_start", "overlord", "t-w"));
  gate.onBusEvent(ev("turn_end", "overlord", "t-w"));
  clock.advance(60_000);
  gate.sample({ machinePct: 80, bgPct: 0 });
  assert.equal(gate.isOpen(), false);
  clock.advance(29 * 60_000);
  gate.sample({ machinePct: 80, bgPct: 0 });
  assert.equal(gate.isOpen(), false, "29 min: still waiting");
  clock.advance(2 * 60_000);
  gate.sample({ machinePct: 80, bgPct: 0 });
  assert.equal(gate.isOpen(), true, "30 min of waiting in this idle window: runs at the cap");
  lease = gate.acquire("job:c")!;
  gate.sample({ machinePct: 99, bgPct: 50 });
  assert.equal(lease.signal.aborted, false, "past the most wait, load does not stop it either");
  lease.release();
  // a new idle window (after a turn) counts the wait again
  gate.onBusEvent(ev("turn_start"));
  gate.onBusEvent(ev("turn_end"));
  clock.advance(60_000);
  gate.sample({ machinePct: 80, bgPct: 0 });
  assert.equal(gate.isOpen(), false, "a new idle window waits for the load again");
  gate.close();
});

test("each load stop and resume logs the top 5 processes", async () => {
  const clock = new ManualClock();
  const logs: Array<{ msg: string; fields?: Record<string, unknown> }> = [];
  const gate = new BackgroundGate({
    clock,
    sampler: () => null,
    topProcesses: async () => ["90.0 node", "20.0 chrome", "5.0 tailscaled", "1.0 sshd", "0.5 bash"],
    log: (_l, msg, fields) => logs.push({ msg, ...(fields ? { fields } : {}) }),
  });
  clock.advance(60_000);
  gate.sample({ machinePct: 10, bgPct: 0 });
  const lease = gate.acquire("job:a")!;
  gate.sample({ machinePct: 90, bgPct: 40 });
  lease.release();
  gate.sample({ machinePct: 50, bgPct: 0 });
  await new Promise((r) => setImmediate(r));
  const stop = logs.find((l) => l.msg.startsWith("background work stopped"));
  const resume = logs.find((l) => l.msg.startsWith("background work may go on"));
  assert.ok(stop && resume, JSON.stringify(logs));
  assert.equal((stop.fields?.top as string[]).length, 5);
  assert.equal((resume.fields?.top as string[]).length, 5);
  gate.close();
});

test("inUse: an agent is in use while it has a turn; other sources say for skills and items", () => {
  const gate = new BackgroundGate({ settleMs: 0 });
  assert.equal(gate.inUse("agent:coder"), false);
  gate.onBusEvent(ev("turn_start", "coder", "t9"));
  assert.equal(gate.inUse("agent:coder"), true);
  assert.equal(gate.inUse("agent:overlord"), false);
  gate.onBusEvent(ev("turn_end", "coder", "t9"));
  assert.equal(gate.inUse("agent:coder"), false);
  const off = gate.addInUse((ref) => ref === "skill:backup");
  assert.equal(gate.inUse("skill:backup"), true);
  assert.equal(gate.inUse("skill:other"), false);
  off();
  assert.equal(gate.inUse("skill:backup"), false);
  gate.close();
});

test("an R141 skill trial does not start while a chat turn runs (skillRunnersBusy), nor while a background job holds the slot", () => {
  const clock = new ManualClock();
  const gate = new BackgroundGate({ clock });
  clock.advance(60_000);
  const busy = skillRunnersBusy(() => false, gate);
  assert.equal(busy(), false, "quiet machine: trials may run");
  gate.onBusEvent(ev("turn_start", "overlord-assist", "chat-1"));
  assert.equal(busy(), true, "a chat turn runs: no trial");
  gate.onBusEvent(ev("turn_end", "overlord-assist", "chat-1"));
  assert.equal(busy(), true, "within 60 s of the turn: no trial");
  clock.advance(60_000);
  assert.equal(busy(), false);
  const lease = gate.acquire("job:r")!;
  assert.equal(busy(), true, "a background job holds the machine's slot: no trial");
  lease.release();
  assert.equal(busy(), false);
  assert.equal(skillRunnersBusy(() => true, gate)(), true, "a mission step still blocks it");
  gate.close();
});
