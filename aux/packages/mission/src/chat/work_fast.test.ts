// Card t_72e96490 (R76): watch jobs with a check plan. A fake clock, a fake machine and a fake quick port: a tick with a plan
// needs no model call (mode on); every doubt falls back to today's agent turn; shadow acts on the agent turn only.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatWork, type QuickPort, type WorkJob } from "./work.ts";

const PLAN = JSON.stringify({
  read: { app: "https://vaos.example.test", op: "machine_load", args: {} },
  extract: "load.one",
  rule: { kind: "threshold", field: "load.one", cmp: ">", value: 8, for_checks: 2 },
});
const JEV_PLAN = JSON.stringify({
  read: { app: "https://vaos.example.test", op: "machine_load", args: {} },
  extract: "state",
  rule: { kind: "jev", question: "Does this status word mean the machine needs attention?" },
});
const AGENT_QUIET = '{"met":false,"status":"agent: quiet"}';
const AGENT_MET = '{"met":true,"status":"agent: load 12"}';

type Read = { ok: true; data: unknown } | { ok: false; reason: string };

function rig(o: { mode?: "off" | "shadow" | "on"; readings?: "off" | "reduced"; agent?: string[]; reads?: Read[]; p?: Array<{ p: number } | { fallback: string }>; canRead?: boolean; knownOp?: boolean; throws?: boolean; noValidation?: boolean }) {
  let t = 1_000_000;
  let timers: Array<{ at: number; fn: () => void }> = [];
  let saved: WorkJob[] = [];
  const posts: string[] = [];
  const findings: string[] = [];
  const agentPrompts: string[] = [];
  const audits: Array<Record<string, unknown>> = [];
  const asked: Array<{ question: string; state: Record<string, unknown> }> = [];
  const reads: Read[] = [...(o.noValidation ? [] : [{ ok: true, data: { load: { one: 1 }, state: "ok" } } as Read]), ...(o.reads ?? [])]; // the first read is the one real read that checks the plan
  let readBase = 0;
  let readCalls = 0;
  let running = 0;
  let maxRunning = 0;
  const agent = [...(o.agent ?? [])];
  const settings = { mode: o.mode ?? "on", readings: o.readings ?? "off" };
  const quick: QuickPort = {
    settings: () => ({ ...settings }),
    canRead: () => o.canRead ?? true,
    knownOp: async () => o.knownOp ?? true,
    read: async () => { readCalls++; return reads.shift() ?? { ok: false, reason: "nothing left in the test" }; },
    yesno: async (q) => { if (o.throws) throw new Error("boom"); asked.push({ question: q.question, state: q.state }); return o.p?.shift() ?? { fallback: "error" }; },
    audit: (p) => { audits.push(p); },
  };
  const w = new ChatWork({
    store: { read: async () => saved, write: async (j) => { saved = JSON.parse(JSON.stringify(j)); } },
    now: () => t,
    setTimer: (fn, ms) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    clearTimer: (x) => { timers = timers.filter((y) => y !== x); },
    check: async (_job, prompt) => { running++; maxRunning = Math.max(maxRunning, running); await new Promise((r) => setImmediate(r)); running--; agentPrompts.push(prompt); return agent.shift() ?? AGENT_QUIET; },
    post: async (_j, text) => { posts.push(text); },
    finding: async (_j, text) => { findings.push(text); },
    missionActive: async () => true,
    quick,
  });
  const settle = async () => { for (let i = 0; i < 40; i++) await new Promise((r) => setImmediate(r)); await w.settled(); };
  const tick = async (n = 1) => { for (let i = 0; i < n; i++) { t += 60_000; for (const x of timers.filter((y) => y.at <= t)) { timers = timers.filter((y) => y !== x); x.fn(); } await settle(); } };
  const base = { mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "watch the load", report_when: "the load stays above 8", every_minutes: 1 };
  /** Adds the job; the plan turn is the first agent answer. Returns the agent prompts counted after the plan was written. */
  const addJob = async () => { const j = await w.add(base); await settle(); readBase = readCalls; return j; };
  return { w, posts, findings, agentPrompts, audits, asked, settings, addJob, tick, settle, saved: () => saved, readCalls: () => readCalls - readBase, maxRunning: () => maxRunning, job: () => w.jobs()[0]! };
}

const load = (n: number): Read => ({ ok: true, data: { load: { one: n } } });

test("mode on: a threshold met and not met costs no model call after the plan, and the same renotify rule as the agent path applies", async () => {
  // load: 3, 9 (1st in a row), 9 (2nd: met, post), then 9 for 11 more checks (renotify at the 12th check after the post)
  const reads = [load(3), load(9), load(9), ...Array.from({ length: 12 }, () => load(9))];
  const r = rig({ agent: [PLAN], reads });
  await r.addJob();
  assert.equal(r.agentPrompts.length, 1); // the one plan turn
  assert.ok(r.job().plan);
  await r.tick(2);
  assert.equal(r.posts.length, 0); // 3, then 9 once: not met
  assert.equal(r.job().met, false);
  await r.tick(1);
  assert.equal(r.posts.length, 1); // 9 twice in a row: met, said once
  assert.match(r.posts[0]!, /^box agent: load one is 9, above 8 for 2 checks in a row$/);
  assert.equal(r.findings.length, 1);
  await r.tick(11);
  assert.equal(r.posts.length, 1); // still met: not repeated before the renotify count
  await r.tick(1);
  assert.equal(r.posts.length, 2); // the 12th check since the alert repeats it, as with the agent
  assert.equal(r.agentPrompts.length, 1); // no agent turn after the plan: zero model calls for 15 ticks
  assert.equal(r.readCalls(), 15);
  assert.equal(r.job().checks, 15);
  assert.equal(r.job().last_status, "load one is 9, above 8 for 2 checks in a row");
});

test("a streak that breaks starts again", async () => {
  const r = rig({ agent: [PLAN], reads: [load(9), load(1), load(9), load(9)] });
  await r.addJob();
  await r.tick(3);
  assert.equal(r.posts.length, 0);
  await r.tick(1);
  assert.equal(r.posts.length, 1);
});

test("a failed read: that tick is today's agent turn, and its answer is the one acted on", async () => {
  const r = rig({ agent: [PLAN, AGENT_MET], reads: [{ ok: false, reason: "login_expired" }] });
  await r.addJob();
  await r.tick(1);
  assert.equal(r.agentPrompts.length, 2); // plan + this tick's check
  assert.match(r.agentPrompts[1]!, /Watch check for the mission job/);
  assert.equal(r.posts.length, 1);
  assert.equal(r.posts[0], "box agent: agent: load 12");
  assert.ok(r.job().plan); // one failure keeps the plan
});

test("a read with the field missing, or a word where a number is needed, is a fallback too", async () => {
  const r = rig({ agent: [PLAN, AGENT_QUIET, AGENT_QUIET], reads: [{ ok: true, data: { load: {} } }, { ok: true, data: { load: { one: "high" } } }] });
  await r.addJob();
  await r.tick(2);
  assert.equal(r.agentPrompts.length, 3);
});

test("3 failed reads in a row drop the plan for good and post exactly one plain line; a good read in between resets the count", async () => {
  const bad: Read = { ok: false, reason: "op_check_failed" };
  const r = rig({ agent: [PLAN], reads: [bad, bad, load(1), bad, bad, bad, load(1)] });
  await r.addJob();
  await r.tick(2);
  assert.ok(r.job().plan);
  await r.tick(1); // good read: the count starts over
  await r.tick(2);
  assert.ok(r.job().plan);
  assert.equal(r.posts.length, 0);
  await r.tick(1); // third failure in a row
  assert.equal(r.job().plan, undefined);
  assert.deepEqual(r.posts, ["box: the quick check stopped working, so the agent checks it now"]);
  const agentBefore = r.agentPrompts.length;
  await r.tick(3); // from now on every tick is an agent turn and the line is not repeated
  assert.equal(r.agentPrompts.length, agentBefore + 3);
  assert.equal(r.readCalls(), 6); // no read after the plan was dropped
  assert.equal(r.posts.filter((p) => /quick check stopped/.test(p)).length, 1);
  assert.equal(r.saved()[0]!.plan, undefined);
});

test("a jev rule with readings reduced asks the decider with the reduced reading only and acts on a sure answer", async () => {
  const r = rig({ readings: "reduced", agent: [JEV_PLAN], reads: [{ ok: true, data: { state: "degraded", secret: "token-abc" } }, { ok: true, data: { state: "ok" } }], p: [{ p: 0.97 }, { p: 0.03 }] });
  await r.addJob();
  await r.tick(1);
  assert.equal(r.asked.length, 1);
  assert.deepEqual(r.asked[0]!.state, { reading: "degraded", name: "state" }); // a short status word, nothing else of the answer
  assert.equal(r.posts.length, 1);
  assert.match(r.posts[0]!, /^box agent: state is degraded/);
  await r.tick(1);
  assert.equal(r.asked.length, 2);
  assert.equal(r.job().met, false);
  assert.equal(r.agentPrompts.length, 1); // plan only: no model call besides JEV
});

test("a jev answer that is not sure (0.5) or a decider fallback or error is an agent turn", async () => {
  const r = rig({ readings: "reduced", agent: [JEV_PLAN, AGENT_QUIET, AGENT_QUIET, AGENT_MET], reads: [{ ok: true, data: { state: "meh" } }, { ok: true, data: { state: "meh" } }, { ok: true, data: { state: "meh" } }], p: [{ p: 0.5 }, { fallback: "timeout" }] });
  await r.addJob();
  await r.tick(3); // 0.5, a fallback, then the rig's decider throws nothing left -> fallback "error"
  assert.equal(r.agentPrompts.length, 4);
  assert.equal(r.posts.length, 1); // only the third agent answer was met
  assert.ok(r.job().plan); // a decider fallback is not a failed read
});

test("a decider that throws is an agent turn", async () => {
  const r = rig({ readings: "reduced", agent: [JEV_PLAN, AGENT_QUIET], reads: [{ ok: true, data: { state: "meh" } }], throws: true });
  await r.addJob();
  await r.tick(1);
  assert.equal(r.agentPrompts.length, 2);
  assert.ok(r.job().plan);
});

test("readings off: a jev rule never calls the decider, and every tick is an agent turn", async () => {
  const r = rig({ readings: "off", agent: [JEV_PLAN, AGENT_QUIET, AGENT_QUIET], reads: [{ ok: true, data: { state: "x" } }], p: [{ p: 0.99 }] });
  await r.addJob();
  await r.tick(2);
  assert.equal(r.asked.length, 0);
  assert.equal(r.agentPrompts.length, 3);
  assert.ok(r.job().plan);
});

test("mode off: no plan turn at add and every tick is today's agent turn", async () => {
  const r = rig({ mode: "off", agent: [AGENT_QUIET, AGENT_QUIET] });
  await r.addJob();
  assert.equal(r.agentPrompts.length, 0);
  assert.equal(r.job().plan, undefined);
  await r.tick(2);
  assert.equal(r.agentPrompts.length, 2);
  assert.equal(r.readCalls(), 0);
});

test("a plan turned off later is ignored: mode off means today's path even for a job that has a plan", async () => {
  const r = rig({ agent: [PLAN, AGENT_QUIET], reads: [load(9)] });
  await r.addJob();
  r.settings.mode = "off";
  await r.tick(1);
  assert.equal(r.agentPrompts.length, 2);
  assert.equal(r.readCalls(), 0);
});

test("shadow: both run, the agent turn is acted on, and the plan's verdict is recorded as agree true or false", async () => {
  // tick 1: plan says not met (3), agent says not met -> agree. tick 2: plan says met-streak 1 (not met), agent says met -> disagree.
  const r = rig({ mode: "shadow", agent: [PLAN, AGENT_QUIET, AGENT_MET], reads: [load(3), load(9)] });
  await r.addJob();
  await r.tick(1);
  assert.equal(r.agentPrompts.length, 2);
  await r.tick(1);
  assert.equal(r.agentPrompts.length, 3);
  assert.equal(r.posts.length, 1); // acted on the agent's answer, not the plan's
  assert.equal(r.posts[0], "box agent: agent: load 12");
  const shadow = r.audits.filter((a) => a["outcome"] === "shadow");
  assert.equal(shadow.length, 2);
  assert.deepEqual(shadow.map((a) => a["agree"]), [true, false]);
  for (const a of shadow) { assert.equal(a["use"], "monitor"); assert.equal(a["decided"], "rule"); assert.equal(a["job_id"], r.job().id); }
});

test("shadow: a failed read records nothing to compare and the agent turn still runs", async () => {
  const r = rig({ mode: "shadow", agent: [PLAN, AGENT_QUIET], reads: [{ ok: false, reason: "x" }] });
  await r.addJob();
  await r.tick(1);
  assert.equal(r.audits.filter((a) => a["outcome"] === "shadow").length, 0);
  assert.equal(r.agentPrompts.length, 2);
});

test("the plan turn: none, an unknown op, an unknown field or a machine that cannot read gives no plan, and the job still works", async () => {
  const none = rig({ agent: ["none", AGENT_QUIET] });
  await none.addJob();
  assert.equal(none.job().plan, undefined);
  await none.tick(1);
  assert.equal(none.agentPrompts.length, 2);

  const unknownOp = rig({ agent: [PLAN], knownOp: false });
  await unknownOp.addJob();
  assert.equal(unknownOp.job().plan, undefined);
  assert.equal(unknownOp.readCalls(), 0);

  const unknownField = rig({ agent: [PLAN], noValidation: true, reads: [{ ok: true, data: { load: { five: 1 } } }] });
  await unknownField.addJob();
  assert.equal(unknownField.job().plan, undefined); // the one real read has no load.one

  const minion = rig({ agent: [PLAN], canRead: false });
  await minion.addJob();
  assert.equal(minion.agentPrompts.length, 0); // no plan turn is spent where no quick read can run
  assert.equal(minion.job().plan, undefined);
  assert.match(minion.job().plan_note ?? "", /main machine/);
});

test("the plan turn waits for a check that is running: one machine turn at a time", async () => {
  const r = rig({ agent: [PLAN, PLAN, PLAN], reads: [load(1), load(1)] });
  const base = { mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "watch", report_when: "bad", every_minutes: 1 };
  await r.w.add(base);
  await r.w.add({ ...base, task_id: "T2" });
  await r.settle();
  assert.equal(r.maxRunning(), 1);
});
