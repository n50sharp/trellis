// R158b (Reach's two low findings on the R158 planner journal, card t_99bb8177):
//  1. a step the owner stops, or whose paused question nobody answers (blocked), is journaled too: "stopped" is neither worked nor failed,
//     "blocked" is the refusal (done-when words the app did not show) counted once, not again on top of the refused try that asked the question;
//  2. an owner Retry is balanced like a Skip: the refusal that asked the question is taken back when the same step then succeeds with the same
//     way in the same run, so the lesson reads "worked 1", not "worked 1, failed 1" (lessonIssues steers on worked > failed).
// Fixtures are the Changi runs of 7 Dec (r158_changi.test-util.ts). Pure journal (recordTry / stepTryFrom), real store in a temp dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { emptyPlanJournal, PlanJournalStore, recordTry, stepTryFrom, type PlanJournal } from "./plan_journal.ts";
import { lessonText, type WayLesson, type WordsLesson } from "./plan_journal_words.ts";
import { APP, LIVE, LIVE_PAGE_69, LIVE_PAGE_76, RUN1_STEP1, SHOW_CMD, SHOW_INPUTS, stepTry } from "./r158_changi.test-util.ts";

const NOW = "2026-12-07T04:00:00.000Z";
const waysOf = (j: Pick<PlanJournal, "lessons">): WayLesson[] => j.lessons.filter((l): l is WayLesson => l.kind === "way");
const wordsOf = (j: Pick<PlanJournal, "lessons">): WordsLesson[] => j.lessons.filter((l): l is WordsLesson => l.kind === "words");
const agent = (j: PlanJournal) => waysOf(j).find((l) => l.way.kind === "agent");
const cmd = (j: PlanJournal) => waysOf(j).find((l) => l.way.kind === "command");

/** Live Flights step 3 of one run: the agent's try, refused (the page shows FALLBACK), the owner's Retry, the next try. */
const live = (outcome: "refused" | "confirmed" | "doubt" | "stopped" | "blocked" | "skipped", seq: number, extra: Record<string, unknown> = {}) =>
  stepTry({ mission_id: "m-run1", step: 3, seq, outcome, ...LIVE, evidence: `try ${seq}`, page: [...LIVE_PAGE_76], at: `2026-12-07T01:0${seq}:00.000Z`, ...extra } as never);

test("R158b (2): Retry then the same agent way confirms: the refusal is taken back, the lesson reads worked 1 and not failed 1", () => {
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, live("refused", 1));
  assert.deepEqual([agent(j)?.worked ?? 0, agent(j)?.failed], [0, 1], "after the refusal the way is counted failed");
  recordTry(j, live("confirmed", 2, { page: ['switch "Live Flights: ON"', 'text "69 aircraft"'] }));
  assert.deepEqual([agent(j)?.worked, agent(j)?.failed, agent(j)?.fails_in_row], [1, 0, 0], JSON.stringify(j.lessons));
  assert.match(lessonText(agent(j)!), /it worked 1 time$/, "no ', failed 1' tail");
});

test("R158b (2): Retry that ends confirmed with doubt balances the same; two Retries in a row are both taken back", () => {
  const d = emptyPlanJournal(APP, NOW);
  recordTry(d, live("refused", 1));
  recordTry(d, live("doubt", 2, { page: [...LIVE_PAGE_69] }));
  assert.deepEqual([agent(d)?.worked, agent(d)?.failed], [1, 0]);

  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, live("refused", 1));
  recordTry(j, live("refused", 2));
  assert.deepEqual([agent(j)?.worked ?? 0, agent(j)?.failed, agent(j)?.fails_in_row], [0, 2, 2]);
  recordTry(j, live("confirmed", 3));
  assert.deepEqual([agent(j)?.worked, agent(j)?.failed, agent(j)?.fails_in_row], [1, 0, 0], JSON.stringify(j.lessons));
});

test("R158b (2): a Retry is only balanced once (the same success heard again, or a later success of the step, takes nothing more back)", () => {
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, live("refused", 1));
  recordTry(j, live("confirmed", 2));
  recordTry(j, live("confirmed", 2)); // heard on a second path: counts once
  assert.deepEqual([agent(j)?.worked, agent(j)?.failed], [1, 0]);
  // another run of the mission fails once and then succeeds in a NEW run (no Retry): its refusal stays
  recordTry(j, live("refused", 1, { mission_id: "m-run2", task_id: "m-run2-t1", run_id: "m-run2-r1" }));
  recordTry(j, live("confirmed", 1, { mission_id: "m-run3", task_id: "m-run3-t1", run_id: "m-run3-r1" }));
  assert.deepEqual([agent(j)?.worked, agent(j)?.failed], [2, 1], "a refusal in another run is not a Retry of this one");
});

test("R158b (2): the app command refused, Retry, the same command confirms: its failure is taken back; the agent's own failure of that pass stays", () => {
  const way = { ...SHOW_CMD, inputs: { ...SHOW_INPUTS } };
  const step = { mission_id: "m-run1", step: 1, ...RUN1_STEP1, way, at: "2026-12-07T01:00:00.000Z" };
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, stepTry({ ...step, seq: 1, outcome: "refused", used: "agent", tried: ["direct", "agent"], evidence: "the map stayed on the world view", page: ['text "World"'] } as never));
  assert.deepEqual([cmd(j)?.failed, agent(j)?.failed], [1, 1]);
  recordTry(j, stepTry({ ...step, seq: 2, outcome: "confirmed", used: "direct", tried: ["direct"], evidence: "the app answered" } as never));
  assert.deepEqual([cmd(j)?.worked, cmd(j)?.failed], [1, 0], JSON.stringify(j.lessons));
  assert.equal(agent(j)?.failed, 1, "the agent was not the way that worked: its failure stays");
});

test("R158b (2): the planned command refused, Retry done by the agent: the agent's failure is taken back, the command's failure stays", () => {
  const way = { ...SHOW_CMD, inputs: { ...SHOW_INPUTS } };
  const step = { mission_id: "m-run1", step: 1, ...RUN1_STEP1, way, used: "agent", tried: ["direct", "agent"], at: "2026-12-07T01:00:00.000Z" };
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, stepTry({ ...step, seq: 1, outcome: "refused", evidence: "the map stayed on the world view", page: ['text "World"'] } as never));
  recordTry(j, stepTry({ ...step, seq: 2, outcome: "confirmed", evidence: "the agent moved the map" } as never));
  assert.deepEqual([agent(j)?.worked, agent(j)?.failed], [1, 0], JSON.stringify(j.lessons));
  assert.equal(cmd(j)?.failed, 2, "the command failed in both passes: that is true, and stays");
});

test("R158b (2): a refusal then a success in a LATER run (no Retry) keeps the failure, as before", () => {
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, live("refused", 1, { mission_id: "m-a", task_id: "m-a-t1", run_id: "m-a-r1" }));
  recordTry(j, live("confirmed", 1, { mission_id: "m-b", task_id: "m-b-t1", run_id: "m-b-r1" }));
  assert.deepEqual([agent(j)?.worked, agent(j)?.failed], [1, 1]);
});

test("R158b (1): stopped is journaled as an entry only: neither worked nor failed, no lesson of its own", () => {
  const j = emptyPlanJournal(APP, NOW);
  const learned = recordTry(j, live("stopped", 1, { used: "none", tried: [], evidence: "stopped by the owner", page: [...LIVE_PAGE_76] }));
  assert.deepEqual(learned, []);
  assert.equal(j.entries.length, 1);
  assert.equal(j.entries[0]!.outcome, "stopped");
  assert.deepEqual(j.lessons, [], "nothing learned from a step the owner ended");
  assert.equal(recordTry(j, live("stopped", 1, { used: "none", tried: [], evidence: "stopped by the owner", page: [...LIVE_PAGE_76] })).length, 0);
  assert.equal(j.entries.length, 1, "counted once");

  // after a refusal: the refusal stays what it was (the owner did not say the way was right), the Stop adds an entry and no count
  const k = emptyPlanJournal(APP, NOW);
  recordTry(k, live("refused", 1));
  recordTry(k, live("stopped", 2, { used: "none", tried: [] }));
  assert.deepEqual([agent(k)?.worked ?? 0, agent(k)?.failed], [0, 1]);
  assert.equal(wordsOf(k)[0]?.refused, 1);
  assert.deepEqual(k.entries.map((e) => e.outcome), ["refused", "stopped"]);
});

test("R158b (1): blocked after the paused question is one refusal, not two; a blocked step with no refusal before it is the refusal", () => {
  const j = emptyPlanJournal(APP, NOW);
  recordTry(j, live("refused", 1));
  recordTry(j, live("blocked", 2, { evidence: "nobody answered the question" }));
  assert.deepEqual([agent(j)?.failed, wordsOf(j)[0]?.refused], [1, 1], "the question's refused try already counted it");
  assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "blocked"]);

  const k = emptyPlanJournal(APP, NOW);
  const learned = recordTry(k, live("blocked", 1, { evidence: "the page shows FALLBACK, not ON" }));
  assert.deepEqual([agent(k)?.failed, wordsOf(k)[0]?.refused], [1, 1], JSON.stringify(k.lessons));
  assert.ok(learned.some((l) => /did not show/.test(l)), learned.join("\n"));
  assert.ok(wordsOf(k)[0]!.missing.length > 0, "the done-when words the app did not show");
  assert.equal(wordsOf(k)[0]!.sure, false, "one unanswered question is not yet sure");
});

test("R158b: stepTryFrom reads stopped and blocked off a task.progress payload; the store keeps them", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r158b-journal-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new PlanJournalStore(path.join(dir, "planner"), () => new Date(NOW));
  for (const outcome of ["stopped", "blocked"]) {
    const x = stepTryFrom(
      { task_id: "t1", run_id: "r1", mission_id: "m1", step_try: { step: 2, seq: 2, app: APP, instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, way: { kind: "agent" }, used: "none", tried: [], outcome, evidence: "x", page: LIVE_PAGE_76 } },
      { nowIso: NOW },
    );
    assert.equal(x?.outcome, outcome);
    assert.ok(x);
    store.record(x);
  }
  assert.deepEqual(store.read(APP).entries.map((e) => e.outcome), ["stopped", "blocked"]);
});
