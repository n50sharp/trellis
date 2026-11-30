// v0.11.1 D48 (Cheng 30 Nov, testrun 6): the helper hands a machine ALL of its steps in ONE take_work, in the owner's order,
// clean-up last. Before: it handed one step per take_work, so the owner's 5 steps became 5 tasks and the clean-up (step 5)
// could arrive 2nd (the helper picks the order every turn and the machine runs its tasks in arrival order).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createAssist as createAssistReal, HANDOFF_HELP } from "./assist.ts";

const createAssist = (d: Parameters<typeof createAssistReal>[0]) => createAssistReal({ agentName: () => "", ...d });
const now = () => new Date("2026-11-30T10:00:00Z");
const MACHINES = [{ node: "n_eff", name: "effibit01 (Windows)", online: true }, { node: "n-local", name: "main machine", online: true }];
const BRIEF = [
  "Mission: testrun 6 (draft)",
  "Objective: Step 1: ask effibit01 agent to open the console. Step 2: open the Agents page. Step 3: read the #scribe model. Step 4: report to the overlord. Step 5: clean up.",
  "Plan steps (machine = assignee):",
  "  (no plan yet)",
].join("\n");
const STEPS = ["open the console", "open the Agents page", "read the #scribe model", "report to the overlord", "clean up"];

function scripted(replies: string[]) {
  const prompts: string[] = [];
  return { prompts, runTurn: async (p: string) => (prompts.push(p), replies.shift() ?? "") };
}
type Take = { node: string; instruction: string; steps?: string[] };
function workDeps(takes: Take[]) {
  return {
    take: async (i: { node: string; request: { instruction: string; steps?: string[] } }) => {
      takes.push({ node: i.node, instruction: i.request.instruction, ...(i.request.steps ? { steps: i.request.steps } : {}) });
      return { task_id: `t${takes.length}`, moved_to_running: true, was: "draft", done: Promise.resolve({ text: "ok", outcome: "done" as const }) };
    },
    stop: async () => 0,
    status: () => "",
  };
}
const stateDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "hv0111-"));
const ask = (a: ReturnType<typeof createAssist>) => a.ask({ screen: "operate", text: "run mission testrun 6", mission_id: "m1" });

test("D48: the hand-off rules ask for ONE take_work per machine with every step of it, in order, clean-up last", () => {
  assert.match(HANDOFF_HELP, /ONE take_work per machine/);
  assert.match(HANDOFF_HELP, /every step of that machine/);
  assert.match(HANDOFF_HELP, /clean-up step last/i);
});

test("D48: five steps for effibit01 go out as ONE hand-off carrying all five steps in the owner's order", async () => {
  const takes: Take[] = [];
  const s = scripted([
    JSON.stringify({ say: "Handing all 5 steps to effibit01.", take_work: { machine: "effibit01", instruction: "the five steps", steps: STEPS } }),
    JSON.stringify({ say: "effibit01 did all five steps.", patch: null }),
  ]);
  const a = createAssist({ runTurn: s.runTurn, now, stateDir: stateDir(), missionBrief: () => BRIEF, machines: () => MACHINES, work: workDeps(takes) });
  const r = await ask(a);
  assert.equal(takes.length, 1, "one task for the machine");
  assert.deepEqual(takes[0]!.steps, STEPS);
  assert.equal(takes[0]!.steps!.at(-1), "clean up", "clean-up is the last step");
  assert.match(s.prompts[1]!, /already has ALL of its steps/);
  assert.match(r.say, /five steps/);
});

test("D48 repro (testrun 6): a helper that hands the steps one by one, clean-up 2nd, no longer makes 5 tasks", async () => {
  const takes: Take[] = [];
  const hand = (instruction: string) => JSON.stringify({ say: `Handing: ${instruction}`, take_work: { machine: "effibit01", instruction } });
  const s = scripted([hand("open the console"), hand("clean up"), hand("open the Agents page"), hand("read the #scribe model"), hand("report to the overlord"), JSON.stringify({ say: "done", patch: null })]);
  const a = createAssist({ runTurn: s.runTurn, now, stateDir: stateDir(), missionBrief: () => BRIEF, machines: () => MACHINES, work: workDeps(takes) });
  await ask(a);
  // the first step and a clean-up step go through; the three later work steps are refused (the machine already has its steps)
  assert.deepEqual(takes.map((t) => t.instruction), ["open the console", "clean up"]);
  assert.match(s.prompts[3]!, /already has ALL of its steps in one task/);
});

test("D48: a clean-up step handed after the machine's steps is still allowed (it comes last)", async () => {
  const takes: Take[] = [];
  const s = scripted([
    JSON.stringify({ say: "go", take_work: { machine: "effibit01", instruction: "work", steps: STEPS.slice(0, 4) } }),
    JSON.stringify({ say: "now clean up", take_work: { machine: "effibit01", instruction: "Step 5: clean up" } }),
    JSON.stringify({ say: "all done", patch: null }),
  ]);
  const a = createAssist({ runTurn: s.runTurn, now, stateDir: stateDir(), missionBrief: () => BRIEF, machines: () => MACHINES, work: workDeps(takes) });
  await ask(a);
  assert.deepEqual(takes.map((t) => t.instruction), ["work", "Step 5: clean up"]);
});
