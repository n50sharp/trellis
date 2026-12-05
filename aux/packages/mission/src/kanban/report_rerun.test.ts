// R122 (Kheira v1.0.6): the report of a rerun adds one plain line on what improved since the last run (steps done by a skill before and
// now, time taken, new skills saved), and both runs' reports stay on the mission's board.
import assert from "node:assert/strict";
import { test } from "node:test";

import { buildMissionReport, clockOfSecs } from "./report.ts";
import { KanbanProjection } from "./project.ts";
import type { StepResult } from "../runner/steps.ts";

const live = (step: number, secs: number, learned?: string): StepResult => ({ step, instruction: `Step ${step} work`, way: "agent", tried: ["agent"], confirmed: true, evidence: "ok", secs, ...(learned ? { learned } : {}) });
const bySkill = (step: number, secs: number): StepResult => ({ step, instruction: `Step ${step} work`, way: "skill", tried: ["skill"], confirmed: true, evidence: "ok", secs, skill: `Skill ${step}` });

const base = { mission_id: "m-1", state: "done" as const, objective: "Show ships", met: true, verdict: "Objective met." };

test("the first run's report has no improvement line and counts the new skills saved", () => {
  const first = buildMissionReport({ ...base, stepResults: [live(1, 90, "Skill 1"), live(2, 60, "Skill 2"), live(3, 30)] });
  assert.equal(first.improved, undefined);
  assert.equal(first.secs, 180);
  assert.deepEqual(first.steps.map((s) => s.learned), ["Skill 1", "Skill 2", undefined]);
  assert.match(first.text, /Saved as a skill: Skill 1/);
  assert.doesNotMatch(first.text, /Since the last run/);
});

test("the rerun's report says in one plain line what improved: steps by a skill, the time, the new skills", () => {
  const first = buildMissionReport({ ...base, stepResults: [live(1, 90, "Skill 1"), live(2, 60, "Skill 2"), live(3, 30)] });
  const second = buildMissionReport({ ...base, run: 2, previous: first, stepResults: [bySkill(1, 10), bySkill(2, 8), live(3, 32, "Skill 3")] });
  assert.equal(second.run, 2);
  assert.equal(second.secs, 50);
  assert.equal(second.improved, "Since the last run: 2 of 3 steps ran by a skill (before: 0 of 3). It took 0:50, which is 2:10 faster than the 3:00 before. 1 new skill saved: Skill 3.");
  assert.match(second.text, /Mission report \(done, run 2\)/);
  assert.ok(second.text.split("\n").includes(second.improved!), "the line is in the report text, once");
});

test("a rerun that is not better says so plainly and never claims an improvement", () => {
  const first = buildMissionReport({ ...base, stepResults: [bySkill(1, 10), bySkill(2, 10)] });
  const same = buildMissionReport({ ...base, run: 2, previous: first, stepResults: [bySkill(1, 10), bySkill(2, 10)] });
  assert.equal(same.improved, "Since the last run: 2 of 2 steps ran by a skill (before: 2 of 2). It took 0:20, the same as the 0:20 before.");
  const worse = buildMissionReport({ ...base, run: 2, previous: first, stepResults: [bySkill(1, 10), live(2, 70)] });
  assert.match(worse.improved!, /1 of 2 steps ran by a skill \(before: 2 of 2\)/);
  assert.match(worse.improved!, /slower than the 0:20 before/);
});

test("a previous run with no timings or steps gives a line without the time", () => {
  const first = buildMissionReport({ ...base, fallbackSteps: [{ title: "a", state: "done" }] });
  const second = buildMissionReport({ ...base, run: 2, previous: first, stepResults: [bySkill(1, 10)] });
  assert.equal(second.improved, "Since the last run: 1 of 1 steps ran by a skill (before: 0 of 1).");
});

test("clockOfSecs reads like a clock", () => {
  assert.equal(clockOfSecs(0), "0:00");
  assert.equal(clockOfSecs(130), "2:10");
});

test("the board keeps every run's report, latest first on the card, and the chat history keeps both", () => {
  const first = buildMissionReport({ ...base, at: "2026-12-05T08:00:00.000Z", stepResults: [live(1, 90, "Skill 1")] });
  const second = buildMissionReport({ ...base, at: "2026-12-05T09:00:00.000Z", run: 2, previous: first, stepResults: [bySkill(1, 10)] });
  const k = new KanbanProjection();
  for (const [i, r] of [first, second].entries()) {
    k.apply({ seq: i + 1, event_id: `e${i}`, kind: "mission_msg", ts: r.at, payload: { mission_id: "m-1", msg_id: i === 0 ? "report:m-1" : "report:m-1:2", from: "overlord", text: r.text, report: r, at: r.at } } as never);
  }
  const board = k.board("m-1");
  assert.equal(board.report?.run, 2, "the card shows the latest report");
  assert.deepEqual(board.reports?.map((r) => r.run ?? 1), [1, 2]);
});
