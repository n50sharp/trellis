// R155 (Changi run on effibit01, 7 Dec 2026): a step the machine could not confirm paused and asked the owner Retry / Skip / Stop in the chat,
// but the mission stayed "running" (the task is still running on the machine, so nothing moved it). A step that waits for the owner's answer
// must show the mission as blocked, with a block that says what to reply; the next line from the machine (the owner answered) takes it back to running.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MissionStore } from "../store/store.ts";
import type { MissionEvent } from "../store/projection.ts";
import { FindingsConsumer, isOwnerQuestion, isOwnerQuestionReason } from "./consume.ts";
import { pausedQuestion, watchPausedQuestion } from "../runner/steps.ts";
import { blockOf } from "../plan/resume.ts";

let seq = 0;
function ev(kind: string, payload: Record<string, unknown>): MissionEvent {
  seq++;
  return { seq, event_id: `e-${seq}`, kind, ts: `2026-12-07T10:00:${String(seq).padStart(2, "0")}Z`, payload };
}

const QUESTION = pausedQuestion({ step: 3, steps: 7, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: 'page "God\'s Eye View"' });

function start(c: FindingsConsumer): void {
  seq = 0;
  for (const e of [
    ev("mission_created", { mission_id: "m-1", text: "Changi", interests: [] }),
    ev("mission_state_change", { mission_id: "m-1", from: "draft", to: "planned" }),
    ev("mission_planned", { mission_id: "m-1", revision: 1, steps: [{ step_no: 1, instruction: "open", assignee: "minion:eff", app_origin: "https://app.example", task_id: "t-1" }] }),
    ev("task_assigned", { op: "create", task_id: "t-1", run_id: "queue:t-1", mission_id: "m-1", assignee: "minion:eff" }),
    ev("task_claimed", { task_id: "t-1", run_id: "r-1", claimed_by: "eff" }),
    ev("task_progress", { task_id: "t-1", run_id: "r-1", text: "Step 3 of 7: Turn the live flights layer on" }),
  ]) c.apply(e);
}

async function withConsumer(fn: (c: FindingsConsumer) => void | Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "r155-question-"));
  const store = new MissionStore(join(dir, "fleet.db"));
  try {
    await fn(new FindingsConsumer(store));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

test("R155: the runner's Retry / Skip / Stop questions are recognised (a step and a watch), other progress lines are not", () => {
  assert.equal(isOwnerQuestion(QUESTION), true);
  assert.equal(isOwnerQuestion(watchPausedQuestion({ step: 5, steps: 9, instruction: "Watch the track", at_s: 90, detail: "no reading" })), true);
  assert.equal(isOwnerQuestion("I did not understand that. Reply Retry (try this step again), Skip (go on to the next step) or Stop (end the mission)."), true);
  assert.equal(isOwnerQuestion("Step 3 of 7: Turn the live flights layer on"), false);
  assert.equal(isOwnerQuestion("Step 3 of 7 is not confirmed yet: trying a different way once."), false);
  assert.equal(isOwnerQuestion(undefined), false);
});

test("R155: a question waiting for the owner moves the mission to blocked; the machine's next line (the owner answered) moves it back to running", () =>
  withConsumer((c) => {
    start(c);
    assert.equal(c.store.get("m-1")!.state, "running");
    const asked = c.apply(ev("task_progress", { task_id: "t-1", run_id: "r-1", text: QUESTION }));
    assert.ok(asked.applied, asked.reason);
    assert.equal(c.store.get("m-1")!.state, "blocked", "a step waiting for Retry / Skip / Stop is a blocked mission");
    const row = c.taskStates("m-1").find((t) => t.task_id === "t-1")!;
    assert.deepEqual([row.state, row.final], ["blocked", false]);
    assert.equal(isOwnerQuestionReason(row.block_reason), true, String(row.block_reason));
    // the owner said Retry: the machine goes on with the step
    c.apply(ev("task_progress", { task_id: "t-1", run_id: "r-1", text: "Step 3 of 7: Turn the live flights layer on" }));
    assert.equal(c.store.get("m-1")!.state, "running");
    assert.equal(c.taskStates("m-1").find((t) => t.task_id === "t-1")!.state, "running");
  }));

test("R155: the machine's lease renewal (task.claim of the same run) does not clear the question; a claim of a new run does", () =>
  withConsumer((c) => {
    start(c);
    c.apply(ev("task_progress", { task_id: "t-1", run_id: "r-1", text: QUESTION }));
    c.apply(ev("task_claimed", { task_id: "t-1", run_id: "r-1", claimed_by: "eff", lease_expires: "2026-12-07T10:20:00Z" }));
    assert.equal(c.store.get("m-1")!.state, "blocked", "a lease renewal is not an answer");
    assert.equal(c.taskStates("m-1").find((t) => t.task_id === "t-1")!.state, "blocked");
    c.apply(ev("task_claimed", { task_id: "t-1", run_id: "r-2", claimed_by: "eff" }));
    assert.equal(c.store.get("m-1")!.state, "running", "the task was started again: nothing waits any more");
  }));

test("R155: the same question again after a Retry blocks the mission again; the block says what to reply and is not a Continue", () =>
  withConsumer((c) => {
    start(c);
    c.apply(ev("task_progress", { task_id: "t-1", run_id: "r-1", text: QUESTION }));
    c.apply(ev("task_progress", { task_id: "t-1", run_id: "r-1", text: "Step 3 of 7: Turn the live flights layer on" }));
    c.apply(ev("task_progress", { task_id: "t-1", run_id: "r-1", text: QUESTION }));
    assert.equal(c.store.get("m-1")!.state, "blocked");
    const blocked = c.taskStates("m-1").filter((t) => t.state === "blocked" && !t.final).map((t) => ({ task_id: t.task_id, reason: t.block_reason ?? "blocked", node: "eff", step: 3, steps: 7 }));
    const b = blockOf({ state: "blocked", blocked })!;
    assert.equal(b.kind, "question");
    assert.equal(b.task_id, "t-1");
    assert.match(b.text, /Retry/);
    assert.match(b.text, /Skip/);
    assert.match(b.text, /Stop/);
    assert.match(b.text, /step 3 of 7/i);
  }));

test("R155: the owner's Stop ends the paused step (owner_stopped); the mission does not stay blocked on the question", () =>
  withConsumer((c) => {
    start(c);
    c.apply(ev("task_progress", { task_id: "t-1", run_id: "r-1", text: QUESTION }));
    c.apply(ev("task_blocked", { task_id: "t-1", run_id: "r-1", block_reason: "owner_stopped", detail: "Stopped by the owner at step 3 of 7", final: true }));
    const row = c.taskStates("m-1").find((t) => t.task_id === "t-1")!;
    assert.deepEqual([row.state, row.block_reason, row.final], ["blocked", "owner_stopped", true]);
    assert.equal(c.store.get("m-1")!.state, "judging", "every task ended: the mission goes on to its report");
  }));
