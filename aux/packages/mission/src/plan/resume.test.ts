// Continue re-dispatches a blocked task to the same machine from its step; an approval block is refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner, missionResumeStep, missionStepCount, missionWallSeconds, turnTextFor } from "../runner/run.ts";
import type { MissionAgentPort, MissionTurnRequest } from "../runner/types.ts";
import type { TasksPort } from "./fanout.ts";
import { runApprovals } from "../trust/run_approvals.ts";
import { APPROVAL_REFUSAL, ResumeRefused, blockOf, continueBlocked, continueText, dropBodyOf, dropText, resumeBodyOf, stepAfterLine, stopReason, type MissionBlock } from "./resume.ts";

const STEPS = ["Open the form", "Fill in the form", "Send it", "Check the receipt", "Write it down"];
const FIRST_BODY = { mission_id: "mis-1", app_origin: "http://app.test", instruction: "Do these steps in this order", steps: STEPS, mode: "operator" };
const WALL_LINE = "Ran out of time on step 2 of 5 (Fill in the form) after 10 minutes";

function fakeTasks(): { port: TasksPort; made: Array<Parameters<TasksPort["create"]>[0]> } {
  const made: Array<Parameters<TasksPort["create"]>[0]> = [];
  return {
    made,
    port: {
      async create(p) {
        made.push(p);
        return { task: { task_id: `t-new-${made.length}` }, created: true };
      },
    },
  };
}

const wallBlock: MissionBlock = { kind: "cap", text: WALL_LINE, task_id: "t-old", node: "n1", step: 2, steps: 5 };
const oldTask = { task_id: "t-old", title: "mis-1 steps 1, 2, 3, 4, 5: Open the form", assignee: "minion:n1", body: JSON.stringify(FIRST_BODY), app: { app_id: "a", source: "web", origin: "http://app.test" } };

test("a wall_cap block on step 2 of 5 re-dispatches ONE task to the same node with resume_from_step 2 and a wall for 4 steps", async () => {
  const t = fakeTasks();
  const r = await continueBlocked({ tasks: t.port }, { mission_id: "mis-1", block: wallBlock, task: oldTask, nonce: "abc" });
  assert.equal(t.made.length, 1);
  const made = t.made[0]!;
  assert.equal(made.assignee, "minion:n1");
  assert.equal(made.mission_id, "mis-1");
  assert.deepEqual(made.app, oldTask.app);
  const body = JSON.parse(made.body!);
  assert.equal(body.resume_from_step, 2);
  assert.deepEqual(body.steps, STEPS);
  assert.equal(body.mode, "operator");
  assert.equal(body.resume_of, "t-old");
  assert.equal(r.task_id, "t-new-1");
  assert.equal(r.node, "n1");
  assert.equal(r.step, 2);
  assert.equal(r.wall_s, missionWallSeconds(4));
  assert.equal(r.wall_s, 2400);
  // the key is new for every Continue, so the queue never hands back the blocked task
  assert.notEqual(made.idempotency_key, "mis-1/1");
  assert.match(made.idempotency_key, /abc/);
});

test("the runner's wall for the continued task is for the steps left, and its turn text says where to go on", () => {
  const body = resumeBodyOf(oldTask.body, 2);
  assert.equal(missionResumeStep(body), 2);
  assert.equal(missionStepCount(body), 4);
  assert.equal(missionStepCount(FIRST_BODY), 5);
  const run = { task: { task_id: "t-new-1" }, mission_id: "mis-1", pane_id: "", app: { app_id: "a", source: "web", origin: "http://app.test" } } as never;
  const text = turnTextFor(run, body, []);
  assert.match(text, /Steps 1\.\.1 are done; continue from step 2/);
  assert.match(text, /2\. Fill in the form/, "the list keeps the owner's numbering");
  assert.doesNotMatch(turnTextFor(run, FIRST_BODY, []), /are done; continue from/);
});

test("the clean-up step stays last, and a resume point past the owner's steps is cut back to the last owner step", () => {
  const withCleanup = { ...FIRST_BODY, steps: [...STEPS, "Close everything"], cleanup_last: true };
  const body = resumeBodyOf(JSON.stringify(withCleanup), 3);
  const text = turnTextFor({ task: { task_id: "t" }, mission_id: "mis-1", pane_id: "", app: { app_id: "a", source: "web", origin: "http://x.test" } } as never, body, []);
  assert.match(text, /Steps 1\.\.2 are done; continue from step 3/);
  assert.match(text, /The last step \("Close everything"\) is done for you when the steps above end/);
  assert.equal(missionStepCount(body), 3, "5 owner steps, 2 done");
  assert.equal(missionResumeStep({ ...withCleanup, resume_from_step: 99 }), 5);
  assert.equal(missionResumeStep({ ...withCleanup, resume_from_step: 1 }), 1);
  assert.equal(missionResumeStep({ ...withCleanup, resume_from_step: "2" }), 1);
});

test("an approval block is refused and dispatches nothing", async () => {
  const t = fakeTasks();
  const block: MissionBlock = { kind: "approval", text: "Waiting for you", task_id: "t-old", node: "n1", step: 1, steps: 5 };
  await assert.rejects(continueBlocked({ tasks: t.port }, { mission_id: "mis-1", block, task: oldTask, nonce: "abc" }), (e: unknown) => e instanceof ResumeRefused && e.message === APPROVAL_REFUSAL && e.code === "E_CONFLICT");
  assert.equal(APPROVAL_REFUSAL, "This mission is waiting for an approval: approve or deny it in Agent Chat.");
  assert.equal(t.made.length, 0);
});

test("a block with no task behind it (a machine offline) has nothing to continue", async () => {
  const t = fakeTasks();
  const block = blockOf({ state: "blocked", reason: "a machine is offline", blocked: [] })!;
  assert.equal(block.kind, "error");
  assert.equal(block.text, "a machine is offline");
  await assert.rejects(continueBlocked({ tasks: t.port }, { mission_id: "mis-1", block, task: oldTask, nonce: "x" }), ResumeRefused);
  assert.equal(t.made.length, 0);
});

test("blockOf: kind from the blocked task's reason, approval first, nothing unless the mission is blocked", () => {
  const wall = { task_id: "t1", reason: "wall_cap", detail: WALL_LINE, step: 2, steps: 5, node: "n1" };
  assert.equal(blockOf({ state: "running", blocked: [wall] }), undefined);
  assert.deepEqual(blockOf({ state: "blocked", blocked: [wall] }), { kind: "cap", text: WALL_LINE, task_id: "t1", node: "n1", step: 2, steps: 5 });
  const crash = blockOf({ state: "blocked", blocked: [{ task_id: "t2", reason: "agent_crash", detail: "Stopped with an error on step 3 of 4: boom", step: 3, steps: 4, node: "n2" }] })!;
  assert.equal(crash.kind, "error");
  assert.equal(crash.text, "Stopped with an error on step 3 of 4: boom");
  // no plain line sent (an older machine): the words come from the reason
  const bare = blockOf({ state: "blocked", blocked: [{ task_id: "t3", reason: "turn_cap", step: 1, steps: 2, node: "n1" }] })!;
  assert.equal(bare.kind, "cap");
  assert.match(bare.text, /^Used all its model calls on step 1 of 2/);
  const appCrash = blockOf({ state: "blocked", blocked: [{ task_id: "t4", reason: "app_crash", node: "n1" }] })!;
  assert.equal(appCrash.kind, "error");
  assert.match(appCrash.text, /app_crash/);
  // a task that waits for an owner approval makes it an approval block, whatever else stopped
  const waiting = blockOf({ state: "blocked", blocked: [wall], approval: { task_id: "t9", node: "n3" } })!;
  assert.equal(waiting.kind, "approval");
  assert.equal(waiting.task_id, "t9");
  assert.equal(waiting.node, "n3");
  assert.equal(blockOf({ state: "blocked", blocked: [{ task_id: "t5", reason: "capability_gap", detail: "needs a screenshot tool", node: "n1" }] })!.kind, "approval");
});

test("the audit words", () => {
  assert.equal(continueText("alice", 2, "effibit01"), "alice continued the mission from step 2 on effibit01");
  assert.equal(stopReason("alice", WALL_LINE), `stopped by alice: ${WALL_LINE}`);
});

/** The continued task is stamped Operator, which asks ONCE on the machine at the start of the run: the owner approves it here. */
function approveStarts(): () => void {
  const go = (): void => {
    for (const r of runApprovals.pending()) if (r.kind === "start") runApprovals.decide(r.id, "approve", "cheng");
  };
  const off = runApprovals.onChange(go);
  go();
  return off;
}

// The runner, end to end on the real TaskRunner: the continued task's turn gets the 4-step wall and the resume line.
test("the real runner gives the continued task a wall for the steps left", async () => {
  const turns: Array<MissionTurnRequest & { wall_s?: number }> = [];
  const sender: minion.FleetSender = { send: async () => undefined };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req as never);
      return { stop_reason: "end", text: "done" };
    },
  };
  const mr = createMissionRunner({ stepPauseMs: 0, host: { open: async () => ({ pane_id: "p1" }), close: async () => undefined, closeMission: async () => [] }, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const off = approveStarts();
  try {
    await runner.assign({ task_id: "t-new-1", run_id: "run-1", mission_id: "mis-1", app_id: "a", app: { app_id: "a", source: "web", origin: "http://app.test:4173" }, body: JSON.stringify(resumeBodyOf(oldTask.body, 2)) } as never);
    await runner.idle();
  } finally {
    off();
  }
  assert.equal(turns.length, 1);
  assert.equal(turns[0]!.wall_s, 2400);
  assert.match(turns[0]!.text, /Steps 1\.\.1 are done; continue from step 2/);
});

test("a progress note without a step number on a continued task still names the step it resumed from when it stops", async () => {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) as never };
  const agent: MissionAgentPort = { runTurn: async () => ({ stop_reason: "wall_cap" }) };
  const mr = createMissionRunner({ stepPauseMs: 0, host: { open: async () => ({ pane_id: "p1" }), close: async () => undefined, closeMission: async () => [] }, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const off = approveStarts();
  try {
    await runner.assign({ task_id: "t-new-2", run_id: "run-2", mission_id: "mis-1", app_id: "a", app: { app_id: "a", source: "web", origin: "http://app.test:4173" }, body: JSON.stringify(resumeBodyOf(oldTask.body, 3)) } as never);
    await runner.idle();
  } finally {
    off();
  }
  const blocked = sent.find((s) => s.kind === "task.blocked");
  assert.ok(blocked, "the task ended blocked");
  assert.equal(blocked!.payload["step"], 3);
  assert.equal(blocked!.payload["steps"], 5);
  assert.match(String(blocked!.payload["detail"]), /step 3 of 5/);
});

test("K4: blockOf returns a resumable block for a stopped mission (never approval/question) and undefined for a really failed mission", () => {
  const stoppedRun = blockOf({
    state: "failed",
    reason: "stopped by alice: the mission was stopped while it was running",
    blocked: [{ task_id: "t1", reason: "cancelled", detail: "stopped by alice", step: 2, steps: 5, node: "n1" }],
  });
  assert.ok(stoppedRun);
  assert.equal(stoppedRun.kind, "error");
  assert.equal(stoppedRun.task_id, "t1");
  assert.equal(stoppedRun.node, "n1");
  assert.equal(stoppedRun.step, 2);
  assert.equal(stoppedRun.steps, 5);

  const stoppedApproval = blockOf({
    state: "failed",
    reason: "stopped by alice: Waiting for you",
    blocked: [{ task_id: "t2", reason: "capability_gap", detail: "needs tool", step: 3, steps: 5, node: "n1" }],
    approval: { task_id: "t2", node: "n1" },
  });
  assert.ok(stoppedApproval);
  assert.equal(stoppedApproval.kind, "error", "a stopped mission is no longer waiting on approval");

  const stoppedQuestion = blockOf({
    state: "failed",
    reason: "stopped by alice: question",
    blocked: [{ task_id: "t3", reason: "owner_question@r1", detail: "Retry?", step: 4, steps: 5, node: "n1" }],
  });
  assert.ok(stoppedQuestion);
  assert.equal(stoppedQuestion.kind, "error", "a stopped mission is no longer waiting on a question");

  assert.equal(blockOf({ state: "failed", reason: "minion crashed", blocked: [{ task_id: "t4", reason: "agent_crash", step: 2, steps: 5, node: "n1" }] }), undefined);
  assert.equal(blockOf({ state: "failed", blocked: [{ task_id: "t5", reason: "error", node: "n1" }] }), undefined);
});

// ---- v1.4.7 nc3: the step a task is on, and what goes out and is said after a drop -----------------------------------

test("nc3: stepAfterLine reads the step only from the runner's own lines", () => {
  const cases: Array<[string, number]> = [
    ["Step 3 of 5: Send it", 3],
    ["Step 3 of 5 · clicked x -> ok", 3],
    ["Step 3 of 5 is not confirmed yet: trying a different way once.", 3],
    ["Step 3 of 5 could not be confirmed after one retry, so I stopped there.", 3],
    ["Step 3 of 5 confirmed (agent): x", 4],
    ["Step 3 of 5 confirmed with doubt: x", 4],
    ["Step 3 of 5 confirmed by you: you said it worked.", 4],
    ["Step 3 of 5 not fully checked: x", 4],
    ["Step 3 of 5: confirmed booking is shown", 3],
    ["Skipping step 3 of 5 as you said.", 4],
    ["Going to step 2 of 5 as you said.", 2],
    ["Waiting for the owner's approval on effibit01 (Apprentice mode) before step 3 of 5: Send it. Approve, Change, Skip or Stop.", 3],
  ];
  for (const [line, step] of cases) assert.deepEqual(stepAfterLine(line), { step, steps: 5 }, line);
  for (const other of ["Answer: Step 5 of 5 looks easy", "step 7: Step 2: typing (pane_act)", "Card 1 of 2 on n1: x", "", undefined, 3]) assert.equal(stepAfterLine(other), undefined, String(other));
});

test("nc3: dropBodyOf keeps every field; a heard step wins over a stored one; a body that is not JSON gives nothing", () => {
  const stored = { mission_id: "m1", instruction: "Do", steps: ["A", "B", "C"], mode: "operator", cleanup_last: true };
  assert.deepEqual(JSON.parse(dropBodyOf(JSON.stringify(stored), { step: 2, steps: 3 })!), { ...stored, resume_from_step: 2, resume_after_drop: true });
  assert.deepEqual(JSON.parse(dropBodyOf(JSON.stringify(stored), undefined)!), { ...stored, resume_from_step: 1, resume_after_drop: true });
  const continued = JSON.stringify({ ...stored, resume_from_step: 2 });
  assert.equal(JSON.parse(dropBodyOf(continued, undefined)!).resume_from_step, 2, "a Continue's step stays when no step was heard");
  assert.equal(JSON.parse(dropBodyOf(continued, { step: 3, steps: 3 })!).resume_from_step, 3);
  assert.equal(dropBodyOf("do the form", { step: 2, steps: 3 }), undefined);
});

test("nc3: dropText says the step, or what the machine does when it is back", () => {
  const task = (body: Record<string, unknown>, assignee = "minion:n1") => ({ assignee, body: JSON.stringify(body) });
  const steps = ["A", "B", "C", "Close the apps"];
  assert.equal(dropText("effibit01", task({ steps }), { step: 2, steps: 4 }), "effibit01 dropped out. Going on from step 2 of 4 when it is back.");
  assert.equal(dropText("effibit01", task({ steps, cleanup_last: true }), undefined), "effibit01 dropped out. Going on from step 1 of 3 when it is back.");
  assert.equal(dropText("effibit01", task({ steps }), { step: 5, steps: 4 }), "effibit01 dropped out after the last step. When it is back it only finishes up.");
  assert.equal(dropText("effibit01", task({ instruction: "Do" }), undefined), "effibit01 dropped out. When it is back it looks at the app first and does only what is missing.");
  assert.equal(dropText("effibit01", task({ steps }, "capability:web"), { step: 2, steps: 4 }), "effibit01 dropped out. The next free machine takes over.");
});
