// v1.3.2 jv2 (docs/v1.3.2/v132-design.md, removal cards): the quick check of a watch job is gone with mission/src/fast/.
// A job saved by an older Kheira can still carry a check plan (a threshold rule or a rule of kind 'jev'); it must load, never
// crash, be checked by the machine's agent like any other job, and say the quick check is not available any more.
// The deps below still hand ChatWork an old-style quick port, as an old wiring would: it must never be called.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ChatWork, type WorkJob } from "./work.ts";

const READ = { app: "https://vaos.example.test", op: "machine_load", args: {} };
const LEGACY_PLANS = {
  jev: { read: READ, extract: "state", rule: { kind: "jev", question: "Does this status word mean the machine needs attention?" } },
  threshold: { read: READ, extract: "load.one", rule: { kind: "threshold", field: "load.one", cmp: ">", value: 8, for_checks: 2 } },
};
const NOT_AVAILABLE = /quick check is not available any more/;

function stored(plan: unknown): WorkJob {
  return {
    id: "w_old", mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "watch the load",
    report_when: "load is high", every_minutes: 1, next_at: 1_060_000, state: "watching", met: false, checks: 3, since_alert: 0,
    ...({ plan, plan_tried: true, plan_fails: 1, plan_streak: 1 } as object),
  } as WorkJob;
}

function rig(saved: WorkJob[], answers: string[] = []) {
  let t = 1_000_000;
  let timers: Array<{ at: number; fn: () => void }> = [];
  const posts: string[] = [];
  const findings: string[] = [];
  const prompts: string[] = [];
  const errors: unknown[] = [];
  const oldPort: string[] = [];
  const old = (name: string) => (..._a: unknown[]) => { oldPort.push(name); throw new Error(`old quick port ${name} called`); };
  const deps = {
    store: { read: async () => JSON.parse(JSON.stringify(saved)) as WorkJob[], write: async (j: WorkJob[]) => { saved = JSON.parse(JSON.stringify(j)); } },
    now: () => t,
    setTimer: (fn: () => void, ms: number) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
    clearTimer: (x: unknown) => { timers = timers.filter((y) => y !== x); },
    check: async (_j: WorkJob, prompt: string) => { prompts.push(prompt); return answers.shift() ?? '{"met":false,"status":"agent: quiet"}'; },
    post: async (_j: WorkJob, text: string) => { posts.push(text); },
    finding: async (_j: WorkJob, text: string) => { findings.push(text); },
    missionActive: async () => true,
    onError: (e: unknown) => { errors.push(e); },
    // what an old wiring passed: fast path on, readings allowed
    quick: { settings: () => ({ mode: "on", readings: "reduced" }), canRead: old("canRead"), knownOp: old("knownOp"), read: old("read"), yesno: old("yesno"), audit: old("audit") },
  };
  const w = new ChatWork(deps as ConstructorParameters<typeof ChatWork>[0]);
  const advance = async (ms: number) => {
    t += ms;
    for (const x of timers.filter((y) => y.at <= t)) { timers = timers.filter((y) => y !== x); x.fn(); }
    for (let i = 0; i < 30; i++) await new Promise((r) => setImmediate(r));
  };
  return { w, posts, findings, prompts, errors, oldPort, advance, saved: () => saved };
}

for (const kind of ["jev", "threshold"] as const) {
  test(`a stored job with an old '${kind}' check plan loads, is checked by the agent, and says the quick check is not available`, async () => {
    const r = rig([stored(LEGACY_PLANS[kind])], ['{"met":true,"status":"load 12"}']);
    await r.w.load();
    const job = r.w.jobs("M")[0]!;
    assert.equal(job.state, "watching");
    assert.match(job.plan_note ?? "", NOT_AVAILABLE);
    for (const k of ["plan", "plan_tried", "plan_fails", "plan_streak"]) assert.equal(k in job, false, `${k} is dropped on load`);
    assert.match(r.w.status("M"), /box is watching "watch the load" every 1 min \(3 checks, no look yet; the condition is not met; the quick check is not available any more, so the agent checks it\)\./);

    await r.advance(60_000);
    assert.deepEqual(r.oldPort, [], "no quick read, no decider, no audit");
    assert.deepEqual(r.errors, []);
    assert.equal(r.prompts.length, 1);
    assert.match(r.prompts[0]!, /^Watch check for the mission job you took: watch the load/);
    assert.deepEqual(r.posts, ["box agent: load 12"]);
    assert.deepEqual(r.findings, ["box agent: load 12"]);
    const after = r.saved()[0]!;
    assert.equal(after.checks, 4);
    assert.equal("plan" in after, false, "the saved job no longer carries the plan");
    assert.match(after.plan_note ?? "", NOT_AVAILABLE);
  });
}

test("a stored job with a broken old plan loads too, and a job without one gets no note", async () => {
  const r = rig([stored("not a plan"), { ...stored(undefined), id: "w_new", task_id: "T2" }]);
  for (const k of ["plan", "plan_tried", "plan_fails", "plan_streak"]) delete (r.saved()[1] as unknown as Record<string, unknown>)[k];
  await r.w.load();
  const [old, plain] = r.w.jobs("M");
  assert.match(old!.plan_note ?? "", NOT_AVAILABLE);
  assert.equal(plain!.plan_note, undefined);
  assert.doesNotMatch(r.w.status("M", "n").split(". ")[1] ?? "", /quick check/);
  await r.advance(60_000);
  assert.equal(r.prompts.length, 2);
  assert.deepEqual(r.oldPort, []);
});

test("adding a job spends no plan turn: the first machine turn is the first check", async () => {
  const r = rig([]);
  const job = await r.w.add({ mission_id: "M", task_id: "T", session_id: "s", node: "n", machine_name: "box", instruction: "watch", report_when: "bad", every_minutes: 1 });
  await r.w.settled();
  assert.equal(r.prompts.length, 0);
  assert.equal("plan_tried" in job, false);
  assert.equal(job.plan_note, undefined);
  await r.advance(60_000);
  assert.equal(r.prompts.length, 1);
  assert.match(r.prompts[0]!, /^Watch check for the mission job you took/);
  assert.deepEqual(r.oldPort, []);
});
