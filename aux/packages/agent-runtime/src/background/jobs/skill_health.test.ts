// v1.1.0 C15 (docs/78-v110-design.md 5.3, 6.3, 6.9 'C15'): the skill_health background job, through a fake aux-node bus. It is run by
// skills/src/health_review.test.ts, which imports it (agent-runtime runs only the flat src/*.test.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CAUSE_UNCLEAR, type SkillReviewFacts } from "../../../../skills/src/health_review.ts";
import { JOB_RUNNERS } from "../jobs.ts";
import { BackgroundRuntime, type BgPeer } from "../runtime.ts";
import { SKILL_HEALTH_FACTS_METHOD, SKILL_HEALTH_REVIEW_METHOD, SKILL_HEALTH_RUNNERS, makeSkillHealthJob } from "./skill_health.ts";

type Handler = (p: Record<string, unknown>) => unknown;

const methodNotFound = (m: string) => Object.assign(new Error(`method not found: ${m}`), { code: "-32601" });

/** A bus with the handlers given; any other method is "method not found" (an older aux-node). */
function fakeBus(handlers: Record<string, Handler>) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const bus = {
    async request<R>(method: string, params: unknown): Promise<R> {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      const h = handlers[method];
      if (!h) throw methodNotFound(method);
      return (await h(p)) as R;
    },
  };
  return { bus, calls, reviews: () => calls.filter((c) => c.method === SKILL_HEALTH_REVIEW_METHOD).map((c) => c.params) };
}

const envOf = (bus: unknown, home = "/nonexistent-home") => ({ bus, home, now: () => new Date("2026-12-10T00:00:00Z") }) as never;

function ctxOf(o: { ref?: string; aborted?: boolean; for_agent?: string } = {}) {
  const ac = new AbortController();
  if (o.aborted) ac.abort();
  return { ac, c: { job: { job_id: "skill_health:1", kind: "skill_health", ref: o.ref ?? "r1", attempt: 0, ...(o.for_agent ? { for_agent: o.for_agent } : {}) }, signal: ac.signal, usage: async () => {}, touch: () => {} } as never };
}

/** A fact the rules decide: it fails on one machine only. */
const ruled = (n: number): SkillReviewFacts => ({ skill: `learned-skill-${n}`, state: "broken_after_working", first_bad_run: `run-${n}`, machines_failing: ["ryzen"], machines_working: ["effi"] });
/** A fact no rule decides. */
const unclear = (skill = "learned-maps-show-cloud"): SkillReviewFacts => ({ skill, state: "broken_after_working", first_bad_run: "run-u", changes: [{ kind: "nothing", text: "Nothing Kheira can see changed" }] });

function stubAsk(answer: string | (() => never)) {
  const prompts: string[] = [];
  return { ask: () => async (req: { system: string; prompt: string; signal: AbortSignal }) => (prompts.push(req.prompt), typeof answer === "function" ? answer() : answer), prompts };
}

test("C15 job: at most 5 skills are reviewed in one pass, rule-decided with no model call", async () => {
  const f = fakeBus({ [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [1, 2, 3, 4, 5, 6, 7].map(ruled) }), [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }) });
  let asked = 0;
  let reported = -1;
  const job = makeSkillHealthJob({ ask: () => async () => (asked++, ""), onModelCalls: (n) => void (reported = n) });
  const r = await job(envOf(f.bus), ctxOf().c);
  assert.equal(r.status, "done");
  assert.equal(f.calls.find((c) => c.method === SKILL_HEALTH_FACTS_METHOD)!.params.limit, 5);
  const rv = f.reviews();
  assert.equal(rv.length, 5);
  assert.deepEqual(rv.map((x) => x.skill), [1, 2, 3, 4, 5].map((n) => `learned-skill-${n}`));
  for (const [i, x] of rv.entries()) {
    assert.equal(x.first_bad_run, `run-${i + 1}`);
    assert.equal(x.cause, "It fails on ryzen only.");
    assert.equal(x.action, "wait");
    assert.equal(x.by, "rules");
  }
  assert.equal(asked, 0);
  assert.equal(reported, 0);
  assert.equal(r.changes.length, 5);
  for (const line of r.changes) {
    assert.ok(line.length <= 200, line);
    assert.ok(line.startsWith("reviewed skill"), line);
  }
});

test("C15 job: nothing starts while the owner is active; a stop after the first review leaves the rest for the next idle pass", async () => {
  const f = fakeBus({ [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [1, 2, 3].map(ruled) }), [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }) });
  const job = makeSkillHealthJob();
  const before = await job(envOf(f.bus), ctxOf({ aborted: true }).c);
  assert.equal(before.status, "failed");
  assert.equal(f.calls.length, 0, "no bus request at all");

  const k = ctxOf();
  const g = fakeBus({
    [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [1, 2, 3].map(ruled) }),
    [SKILL_HEALTH_REVIEW_METHOD]: () => {
      k.ac.abort();
      return { event_id: "e" };
    },
  });
  const r = await job(envOf(g.bus), k.c);
  assert.equal(g.reviews().length, 1);
  assert.equal(r.status, "failed");
  assert.equal(r.error, "stopped");
  assert.equal(r.changes.length, 1);
});

test("C15 job: an unclear fact makes exactly one model call and the review says it was decided by the model", async () => {
  const good = stubAsk(JSON.stringify({ cause: "The login page asks for a code now.", action: "wait", why: "x" }));
  const f = fakeBus({ [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [unclear()] }), [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }) });
  const counts: number[] = [];
  const r = await makeSkillHealthJob({ ask: good.ask, onModelCalls: (n) => void counts.push(n) })(envOf(f.bus), ctxOf().c);
  assert.equal(r.status, "done");
  assert.equal(good.prompts.length, 1);
  assert.deepEqual(counts, [1]);
  const [rv] = f.reviews();
  assert.deepEqual([rv!.by, rv!.cause, rv!.action, rv!.skill, rv!.first_bad_run], ["model", "The login page asks for a code now.", "wait", "learned-maps-show-cloud", "run-u"]);

  const bad = stubAsk("no idea, sorry");
  const g = fakeBus({ [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [unclear()] }), [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }) });
  await makeSkillHealthJob({ ask: bad.ask })(envOf(g.bus), ctxOf().c);
  assert.equal(bad.prompts.length, 1);
  const [bv] = g.reviews();
  assert.deepEqual([bv!.cause, bv!.action, bv!.by], [CAUSE_UNCLEAR, "needs_attention", "model"]);
  assert.equal(CAUSE_UNCLEAR, "needs attention, cause unclear");
});

test("C15 job (V8): the review prompt carries the memory item that names the skill", async () => {
  const s = stubAsk(JSON.stringify({ cause: "The layer button moved.", action: "repair", why: "y" }));
  const f = fakeBus({
    [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [unclear()] }),
    [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }),
    "memory.agents": () => ({ agents: ["overlord"] }),
    "memory.manage": (p) => {
      assert.deepEqual([p.action, p.agent], ["list", "overlord"]);
      return {
        rows: [
          { ref: "skill:learned-maps-show-cloud", name: "learned-maps-show-cloud", text: "Maps: show cloud", state: "active" },
          { ref: "item:i1", text: "Maps: show cloud failed: layer button gone", state: "open", since: "2026-12-08T00:00:00Z" },
        ],
      };
    },
  });
  const r = await makeSkillHealthJob({ ask: s.ask })(envOf(f.bus), ctxOf().c);
  assert.equal(r.status, "done");
  assert.match(s.prompts[0]!, /Maps: show cloud failed: layer button gone/);
});

test("C15 job: an aux-node without skill.health_facts (method not found) is skipped, not failed", async () => {
  const f = fakeBus({});
  const r = await makeSkillHealthJob()(envOf(f.bus), ctxOf().c);
  assert.equal(r.status, "skipped");
  assert.match(r.error ?? "", /skill\.health_facts/);
});

test("C15 registration: the default runners run skill_health and failure_notes jobs (not 'no runner for job kind')", async () => {
  assert.equal(typeof JOB_RUNNERS.skill_health, "function");
  assert.equal(typeof JOB_RUNNERS.health_sweep, "function");
  assert.equal(typeof JOB_RUNNERS.failure_notes, "function");
  assert.equal(JOB_RUNNERS.health_sweep, SKILL_HEALTH_RUNNERS.health_sweep);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), "c15-reg-"));
  try {
    const jobs = [
      { job_id: "skill_health:1", kind: "skill_health", ref: "r1", attempt: 0 },
      { job_id: "failure_notes:1", kind: "failure_notes", ref: "r1", attempt: 0, for_agent: "overlord" },
    ];
    const done: Array<Record<string, unknown>> = [];
    const handlers: Record<string, Handler> = {
      "bg.next": () => ({ job: jobs.shift() ?? null }),
      "bg.done": (p) => (done.push(p), {}),
      [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [ruled(1)] }),
      [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }),
      "memory.agents": () => ({ agents: ["overlord"] }),
      "memory.manage": () => ({
        rows: [
          { ref: "skill:learned-maps-show-cloud", name: "learned-maps-show-cloud", text: "Maps: show cloud", state: "active" },
          { ref: "item:i1", text: "Maps: show cloud failed: layer button gone", state: "open", since: "2026-12-07T00:00:00Z" },
          { ref: "item:i2", text: "Maps: show cloud failed again", state: "open", since: "2026-12-08T00:00:00Z" },
        ],
      }),
      "skill.health": () => ({ health: { state: "broken_after_working", wobbly: 0 } }),
      "memory.forget": () => ({}),
      "memory.edit": () => ({ item_id: "i3" }),
    };
    const f = fakeBus(handlers);
    const peer: BgPeer = { request: f.bus.request, onNotification: () => {} };
    const rt = new BackgroundRuntime({ bus: peer, env: envOf(f.bus, home), appendUsage: async () => undefined, waitMs: 0 });
    try {
      assert.equal(await rt.once(), true);
      assert.equal(await rt.once(), true);
    } finally {
      await rt.close();
    }
    const dones = f.calls.filter((c) => c.method === "bg.done").map((c) => c.params);
    assert.equal(dones.length, 2);
    for (const d of dones) assert.equal(d.status, "done", JSON.stringify(d));
    assert.equal(f.reviews().length, 1);
    assert.ok(f.calls.some((c) => c.method === "memory.edit" || c.method === "memory.forget"), "the failure_notes job did its clean-up");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("C15 MEMEVAL: model calls over five rule-decided reviews and one unclear review", async () => {
  let total = 0;
  const count = (n: number) => void (total += n);
  const s = stubAsk(JSON.stringify({ cause: "A cause.", action: "wait", why: "y" }));
  const a = fakeBus({ [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [1, 2, 3, 4, 5].map(ruled) }), [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }) });
  await makeSkillHealthJob({ ask: s.ask, onModelCalls: count })(envOf(a.bus), ctxOf().c);
  // the pass reviews at most 5 skills: the unclear one comes in the next pass
  const b = fakeBus({ [SKILL_HEALTH_FACTS_METHOD]: () => ({ facts: [unclear()] }), [SKILL_HEALTH_REVIEW_METHOD]: () => ({ event_id: "e" }) });
  await makeSkillHealthJob({ ask: s.ask, onModelCalls: count })(envOf(b.bus), ctxOf().c);
  assert.equal(a.reviews().length + b.reviews().length, 6);
  assert.equal(total, 1);
  console.log(`MEMEVAL m13_review_model_calls=${total}`);
});
