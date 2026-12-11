// v1.1.2 M11 workflow skills (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 3 and 6): the background agent's
// side against a fake aux-node bus at the process edge, a stub model and a real skills folder in a temp dir. bg.next hands the
// daily `workflow` job the fingerprints whose second ok run came since the job before (memory/src/projection.ts
// workflowCandidates; the queue side is memory/src/workflow_seen.test.ts). For each, the job reads both runs (history.turn),
// makes ONE curation call for a draft SKILL.md (Agent Skills format), runs the T1 gate and only then writes it with
// created_by workflow and state candidate. No candidate -> no call; a gate failure writes nothing; bg.stop stops at once.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { SkillStore, loadSkills, readUsage, recordCreated, setState, skillIndex, usageFile, usageSettled, type CoreGatePort } from "@trellis/skills";

import { JOB_RUNNERS, type BgJob, type JobCtx, type JobEnv } from "./background/jobs.ts";
import {
  WORKFLOW_JOB,
  WORKFLOW_SYSTEM,
  makeWorkflowJob,
  parseWorkflowSkill,
  runWorkflowJob,
  type WorkflowCount,
  type WorkflowRun,
} from "./background/jobs/workflow.ts";
import { workflowFingerprint, workflowStep } from "../../memory/src/projection.ts";

type Ev = { event_id: string; seq: number; kind: string; ts: string; session_id: string; turn_id: string; sensitivity?: string; payload: Record<string, unknown> };

const STEPS = [
  { tool: "browser", args: (n: number) => ({ action: "open", url: `https://example.com/report/${n}` }) },
  { tool: "read_file", args: (n: number) => ({ path: `/home/o/reports/march-${n}.xlsx` }) },
  { tool: "shell", args: (n: number) => ({ command: `python3 convert.py --in march-${n}.xlsx` }) },
  { tool: "send_message", args: (n: number) => ({ to: "owner", text: `Report ${n} is ready` }) },
];
const STEP_KEYS = STEPS.map((s) => workflowStep(s.tool, s.args(0)));
const FP = workflowFingerprint(STEP_KEYS);

let seq = 0;
function turnEvents(turn: string, agent: string, n: number, o: { result?: string; secret?: boolean } = {}): Ev[] {
  const ev = (kind: string, payload: Record<string, unknown>, sensitivity = "internal"): Ev => ({ event_id: `${turn}-e${++seq}`, seq, kind, ts: new Date().toISOString(), session_id: `s-${turn}`, turn_id: turn, sensitivity, payload });
  const out: Ev[] = [ev("user_msg", { content: [{ type: "text", text: `Convert the March report ${n} and send it to me` }] }, o.secret ? "secret" : "internal")];
  STEPS.forEach((s, i) => {
    out.push(ev("tool_call", { tool_call_id: `${turn}-c${i}`, tool: s.tool, args: s.args(n) }));
    out.push(ev("tool_result", { tool_call_id: `${turn}-c${i}`, ok: true, content: [] }));
  });
  out.push(ev("assistant_msg", { content: [{ type: "text", text: "Done: the report is converted and sent." }] }));
  out.push(ev("turn_outcome", { turn_id: turn, session_id: `s-${turn}`, agent_id: agent, goal: "Convert the March report", result: o.result ?? "done", steps: STEPS.length, tools_failed: 0, owner_signal: "none", ms: 10 }));
  return out;
}

function fakeBus(turns: Record<string, Ev[]>, handlers: Record<string, (params: Record<string, unknown>) => unknown> = {}) {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const bus = {
    request: async <R>(method: string, params: unknown): Promise<R> => {
      const p = (params ?? {}) as Record<string, unknown>;
      calls.push({ method, params: p });
      if (method in handlers) return handlers[method]!(p) as R;
      if (method === "history.turn") return { events: turns[String(p.turn_id)] ?? [] } as R;
      return { ok: true } as R;
    },
  };
  return { bus, calls };
}

const CANDIDATE: WorkflowRun = { fingerprint: FP, steps: STEP_KEYS, first: { turn_id: "t-1", agent: "overlord" }, second: { turn_id: "t-2", agent: "coder" } };

function setup(t: { after(fn: () => void): void }, turns: Record<string, Ev[]>, handlers: Record<string, (params: Record<string, unknown>) => unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "workflow-job-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const shared = path.join(dir, "shared-skills");
  const now = new Date();
  const ledger: unknown[] = [];
  const skills = new SkillStore({ home: path.join(dir, "home"), sharedDir: shared, now: () => now, append: async (e) => (ledger.push(...(e as unknown[])), []) });
  const { bus, calls } = fakeBus(turns, handlers);
  const env = { bus, skills, home: path.join(dir, "home"), workspace: dir, now: () => now } as unknown as JobEnv;
  return { env, calls, shared, skills, ledger };
}

function ctxFor(runs: WorkflowRun[] | undefined, ac = new AbortController()): JobCtx {
  const job: BgJob = { job_id: "workflow:r1", kind: WORKFLOW_JOB, ref: "r1", attempt: 1, ...(runs ? { input: { runs } } : {}) };
  return { job, signal: ac.signal, usage: async () => undefined, touch: () => undefined };
}

const DRAFT = {
  name: "convert-and-send-report",
  description: "Convert a monthly report file and send it to the owner",
  when: "The owner asks for a monthly report converted and sent",
  steps: ["Open the report page in the browser", "Read the report file", "Convert it with the convert script", "Send the owner a short message that it is ready"],
};

function stubModel(answer: () => string, during?: () => void) {
  const asks: Array<{ system: string; prompt: string }> = [];
  const ask = () => async (req: { system: string; prompt: string; signal: AbortSignal }) => {
    asks.push({ system: req.system, prompt: req.prompt });
    during?.();
    return answer();
  };
  return { ask, asks };
}

const skillDirs = (shared: string): string[] => (fs.existsSync(shared) ? fs.readdirSync(shared).filter((n) => !n.startsWith(".") && fs.statSync(path.join(shared, n)).isDirectory()) : []);

test("M11 registration: workflow is a default job kind", () => {
  assert.equal(WORKFLOW_JOB, "workflow");
  assert.equal(JOB_RUNNERS.workflow, runWorkflowJob);
});

test("M11: two ok runs with the same 4 steps give one candidate skill created_by workflow (ONE curation call, after the T1 gate)", async (t) => {
  const s = setup(t, { "t-1": turnEvents("t-1", "overlord", 1), "t-2": turnEvents("t-2", "coder", 2) });
  const model = stubModel(() => "```json\n" + JSON.stringify(DRAFT) + "\n```");
  const counts: WorkflowCount[] = [];
  const job = makeWorkflowJob({ ask: model.ask, onCount: (c) => void counts.push(c) });
  const r = await job(s.env, ctxFor([CANDIDATE]));
  assert.equal(r.status, "done", r.error);
  // both runs were read, each from its own agent; ONE curation call that shows both
  assert.deepEqual(s.calls.filter((c) => c.method === "history.turn").map((c) => [c.params.agent, c.params.turn_id]), [["overlord", "t-1"], ["coder", "t-2"]]);
  assert.equal(model.asks.length, 1);
  assert.equal(model.asks[0]!.system, WORKFLOW_SYSTEM);
  assert.match(model.asks[0]!.prompt, /Convert the March report 1/);
  assert.match(model.asks[0]!.prompt, /Convert the March report 2/);
  assert.match(model.asks[0]!.prompt, /shell/);
  // one skill, in the Agent Skills format, created_by workflow, state candidate
  assert.deepEqual(skillDirs(s.shared), [DRAFT.name]);
  const text = fs.readFileSync(path.join(s.shared, DRAFT.name, "SKILL.md"), "utf8");
  assert.match(text, /^---\n/);
  assert.match(text, /\nname: convert-and-send-report\n/);
  assert.match(text, /\ndescription: .*monthly report/);
  assert.match(text, /created_by: workflow/);
  assert.match(text, new RegExp(`workflow_fingerprint: "?${FP}"?`));
  assert.match(text, /1\. Open the report page in the browser/);
  await usageSettled();
  const u = (await readUsage(usageFile(s.shared)))[DRAFT.name]!;
  assert.equal(u.created_by, "workflow");
  assert.equal(u.state, "candidate");
  assert.equal(r.changes.length, 1);
  assert.match(r.changes[0]!, /new workflow skill convert-and-send-report \(candidate\)/);
  assert.ok(r.changes[0]!.length <= 200);
  assert.deepEqual(counts.map((c) => [c.model_calls, c.made, c.gate_failed]), [[1, 1, 0]]);

  // a second try of the same job (after a stop) makes no second call: the skill of that fingerprint is there
  const again = await job(s.env, ctxFor([CANDIDATE]));
  assert.equal(again.status, "done");
  assert.equal(model.asks.length, 1);
  assert.deepEqual(skillDirs(s.shared), [DRAFT.name]);
});

test("M11: no candidate (one run, or a failed run) makes no call and no skill; a run that reads back failed or secret is skipped", async (t) => {
  const s = setup(t, {
    "t-1": turnEvents("t-1", "overlord", 1),
    "t-2": turnEvents("t-2", "coder", 2, { result: "failed" }),
    "t-3": turnEvents("t-3", "overlord", 3, { secret: true }),
  });
  const model = stubModel(() => JSON.stringify(DRAFT));
  const job = makeWorkflowJob({ ask: model.ask });
  for (const runs of [undefined, []]) {
    const r = await job(s.env, ctxFor(runs));
    assert.equal(r.status, "done");
    assert.deepEqual(r.changes, []);
  }
  const failed = await job(s.env, ctxFor([CANDIDATE]));
  assert.equal(failed.status, "done");
  const secret = await job(s.env, ctxFor([{ ...CANDIDATE, second: { turn_id: "t-3", agent: "overlord" } }]));
  assert.equal(secret.status, "done");
  assert.equal(model.asks.length, 0, "never sent to a model");
  assert.deepEqual(skillDirs(s.shared), []);
  // the background agent's own runs are never read
  const bg = await job(s.env, ctxFor([{ ...CANDIDATE, first: { turn_id: "t-1", agent: "background" } }]));
  assert.equal(bg.status, "done");
  assert.equal(model.asks.length, 0);
});

test("M11: a T1 gate failure writes nothing", async (t) => {
  const s = setup(t, { "t-1": turnEvents("t-1", "overlord", 1), "t-2": turnEvents("t-2", "coder", 2) });
  const reports: unknown[] = [];
  const gate: CoreGatePort = {
    gateRun: async () => ({ run_id: "g-1", files: [{ name: "lint.json", content: JSON.stringify({ forbid_patterns: ["rm -rf"] }) }] }),
    gateReport: async (r) => (reports.push(r), { ok: true }),
  };
  const bad = { ...DRAFT, steps: [...DRAFT.steps, "Clean up with rm -rf the work folder"] };
  const model = stubModel(() => JSON.stringify(bad));
  const counts: WorkflowCount[] = [];
  const r = await makeWorkflowJob({ ask: model.ask, gate: () => gate, onCount: (c) => void counts.push(c) })(s.env, ctxFor([CANDIDATE]));
  assert.equal(r.status, "done");
  assert.deepEqual(r.changes, []);
  assert.match(r.error ?? "", /did not pass the check/);
  assert.equal(model.asks.length, 1);
  assert.equal((reports[0] as { result: string }).result, "fail");
  assert.deepEqual(skillDirs(s.shared), []);
  assert.ok(!s.ledger.some((e) => (e as { kind?: string }).kind === "skill_write"), "no skill_write recorded");
  assert.deepEqual(counts.map((c) => [c.made, c.gate_failed]), [[0, 1]]);
  // a junk answer changes nothing either
  const junk = await makeWorkflowJob({ ask: stubModel(() => "sure, here is a skill").ask })(s.env, ctxFor([CANDIDATE]));
  assert.equal(junk.status, "done");
  assert.deepEqual(skillDirs(s.shared), []);
  assert.equal(parseWorkflowSkill("not json"), null);
  assert.equal(parseWorkflowSkill(JSON.stringify({ ...DRAFT, name: "Bad Name!" })), null);
});

test("M11: the sweep stops at once on bg.stop: nothing asked after the stop, nothing written after a stop during the call", async (t) => {
  const s = setup(t, { "t-1": turnEvents("t-1", "overlord", 1), "t-2": turnEvents("t-2", "coder", 2) });
  // stopped before it starts: nothing read, nothing asked
  const ac = new AbortController();
  ac.abort();
  const model = stubModel(() => JSON.stringify(DRAFT));
  const r = await makeWorkflowJob({ ask: model.ask })(s.env, ctxFor([CANDIDATE], ac));
  assert.equal(r.status, "failed");
  assert.equal(r.error, "stopped");
  assert.equal(model.asks.length, 0);
  assert.equal(s.calls.length, 0);

  // stopped while the model answers: the answer is dropped, no skill, the next candidate is not read
  const ac2 = new AbortController();
  const model2 = stubModel(() => JSON.stringify(DRAFT), () => ac2.abort());
  const other: WorkflowRun = { ...CANDIDATE, fingerprint: "aaaaaaaaaaaa" };
  const before = s.calls.length;
  const r2 = await makeWorkflowJob({ ask: model2.ask })(s.env, ctxFor([CANDIDATE, other], ac2));
  assert.equal(r2.status, "failed");
  assert.equal(r2.error, "stopped");
  assert.equal(model2.asks.length, 1);
  assert.equal(s.calls.length - before, 2, "only the first candidate's two runs were read");
  assert.deepEqual(skillDirs(s.shared), []);
});

test("M11b (a): candidate with 2 good runs is kept, drops candidate: true and (new) in skillIndex", async (t) => {
  let health: Record<string, unknown> = { state: "untested", good_runs: 0, bad_runs: 0 };
  const s = setup(t, { "t-1": turnEvents("t-1", "overlord", 1), "t-2": turnEvents("t-2", "coder", 2) }, {
    "skill.health": () => ({ health }),
  });
  const counts: WorkflowCount[] = [];
  const job = makeWorkflowJob({
    ask: stubModel(() => JSON.stringify(DRAFT)).ask,
    onCount: (c) => void counts.push(c),
  });

  const drafted = await job(s.env, ctxFor([CANDIDATE]));
  assert.equal(drafted.status, "done", drafted.error);
  const skillMdPath = path.join(s.shared, DRAFT.name, "SKILL.md");
  assert.match(fs.readFileSync(skillMdPath, "utf8"), /candidate:\s*true/);
  assert.match(skillIndex((await loadSkills(s.shared)).skills), new RegExp(`- ${DRAFT.name} \\(new\\):`));

  health = { state: "working", good_runs: 2, bad_runs: 0 };
  const r = await job(s.env, ctxFor([]));
  assert.equal(r.status, "done", r.error);
  await usageSettled();
  const u = (await readUsage(usageFile(s.shared)))[DRAFT.name]!;
  assert.equal(u.state, "active");
  assert.doesNotMatch(fs.readFileSync(skillMdPath, "utf8"), /\bcandidate\s*:/);
  const idx = skillIndex((await loadSkills(s.shared)).skills);
  assert.doesNotMatch(idx, /\(new\)/);
  assert.match(idx, new RegExp(`- ${DRAFT.name}: `));
  assert.ok(r.changes.some((c) => c.includes(`kept workflow skill ${DRAFT.name}`)));
  assert.equal(counts[1]!.kept, 1);
  assert.equal(counts[1]!.retired, 0);
  assert.equal(counts[1]!.waiting, 0);
});

test("M11b (b): candidate with 2 bad runs when idle is retired via skill.in_use + memory.owner_change", async (t) => {
  let health: Record<string, unknown> = { state: "untested", good_runs: 0, bad_runs: 0 };
  const s = setup(t, { "t-1": turnEvents("t-1", "overlord", 1), "t-2": turnEvents("t-2", "coder", 2) }, {
    "skill.health": () => ({ health }),
    "skill.in_use": () => ({ in_use: false }),
    "memory.owner_change": (p) => ({
      status: "applied",
      line: `retired ${String(p.ref ?? "").split(" ")[0]?.replace(/^skill:/, "skill ")} (moved to the archive; files kept)`,
    }),
  });
  const counts: WorkflowCount[] = [];
  const job = makeWorkflowJob({
    ask: stubModel(() => JSON.stringify(DRAFT)).ask,
    onCount: (c) => void counts.push(c),
  });
  assert.equal((await job(s.env, ctxFor([CANDIDATE]))).status, "done");

  health = { state: "never_worked", good_runs: 0, bad_runs: 2 };
  const beforeCalls = s.calls.length;
  const r = await job(s.env, ctxFor([]));
  assert.equal(r.status, "done", r.error);
  const newCalls = s.calls.slice(beforeCalls);
  assert.ok(newCalls.some((c) => c.method === "skill.in_use" && c.params.skill === DRAFT.name));
  const oc = newCalls.find((c) => c.method === "memory.owner_change");
  assert.ok(oc, "memory.owner_change was called");
  assert.equal(oc.params.ref, `skill:${DRAFT.name} retire`);
  assert.equal(oc.params.job_id, "workflow:r1");
  await usageSettled();
  assert.equal((await readUsage(usageFile(s.shared)))[DRAFT.name]!.state, "archived");
  assert.ok(r.changes.some((c) => c.includes(`retired skill ${DRAFT.name}`)));
  assert.equal(counts[1]!.retired, 1);
  assert.equal(counts[1]!.kept, 0);
  assert.equal(counts[1]!.waiting, 0);
});

test("M11b (c): candidate with 2 bad runs while in use is not retired, increments waiting and fails softly", async (t) => {
  let health: Record<string, unknown> = { state: "untested", good_runs: 0, bad_runs: 0 };
  const s = setup(t, { "t-1": turnEvents("t-1", "overlord", 1), "t-2": turnEvents("t-2", "coder", 2) }, {
    "skill.health": () => ({ health }),
    "skill.in_use": () => ({ in_use: true }),
    "memory.owner_change": () => {
      throw new Error("memory.owner_change must not be called while in use");
    },
  });
  const counts: WorkflowCount[] = [];
  const job = makeWorkflowJob({
    ask: stubModel(() => JSON.stringify(DRAFT)).ask,
    onCount: (c) => void counts.push(c),
  });
  assert.equal((await job(s.env, ctxFor([CANDIDATE]))).status, "done");

  health = { state: "never_worked", good_runs: 0, bad_runs: 2 };
  const beforeCalls = s.calls.length;
  const r = await job(s.env, ctxFor([]));
  const newCalls = s.calls.slice(beforeCalls);
  assert.ok(newCalls.some((c) => c.method === "skill.in_use" && c.params.skill === DRAFT.name));
  assert.equal(newCalls.some((c) => c.method === "memory.owner_change"), false);
  await usageSettled();
  assert.equal((await readUsage(usageFile(s.shared)))[DRAFT.name]!.state, "candidate");
  assert.equal(counts[1]!.waiting, 1);
  assert.equal(counts[1]!.retired, 0);
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /in use: tried again later/);
});

test("M11b (d): a kept skill (state active, no candidate) is never retired even with bad_runs: 5", async (t) => {
  const s = setup(t, {}, {
    "skill.health": () => ({ health: { state: "broken_after_working", good_runs: 2, bad_runs: 5 } }),
    "skill.in_use": () => {
      throw new Error("skill.in_use must not be called for an active skill");
    },
    "memory.owner_change": () => {
      throw new Error("memory.owner_change must not be called for an active skill");
    },
  });
  await s.skills.manage({
    action: "create",
    name: DRAFT.name,
    content: [
      "---",
      `name: ${DRAFT.name}`,
      `description: "${DRAFT.description}"`,
      "metadata:",
      "  created_by: workflow",
      `  workflow_fingerprint: "${FP}"`,
      "---",
      "1. Step one",
      "2. Step two",
      "",
    ].join("\n"),
  });
  await usageSettled();
  await recordCreated(usageFile(s.shared), DRAFT.name, "workflow", new Date());
  await setState(usageFile(s.shared), DRAFT.name, "active", new Date());

  const counts: WorkflowCount[] = [];
  const r = await makeWorkflowJob({
    ask: stubModel(() => JSON.stringify(DRAFT)).ask,
    onCount: (c) => void counts.push(c),
  })(s.env, ctxFor([]));
  assert.equal(r.status, "done", r.error);
  assert.equal(s.calls.some((c) => c.method === "skill.in_use"), false);
  assert.equal(s.calls.some((c) => c.method === "memory.owner_change"), false);
  assert.equal((await readUsage(usageFile(s.shared)))[DRAFT.name]!.state, "active");
  assert.equal(counts[0]!.kept, 0);
  assert.equal(counts[0]!.retired, 0);
  assert.equal(counts[0]!.waiting, 0);
});
