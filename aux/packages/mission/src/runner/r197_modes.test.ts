// See 05-v1.1.1-design.md. The three modes on the
// working machine, end to end. The fake overlord is the task body it stamps (fan-out's mode + plan_approved, or Agent
// Chat's workTaskBody) and its mission.mode push (runApprovals.setMissionMode); the fake minion is the real TaskRunner +
// MissionRunner with a stub pane. Apprentice asks Approve / Change / Skip / Stop before EVERY step; Operator asks once at
// the start of the run; Supervisor never asks here (a failed step is retried once, then the run stops with a report line).
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { type StepPort, type StepSkillCall, type StepSkillResult } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";
import { type Mode } from "../trust/modes.ts";
import { createRunApprovals, runApprovals, STEP_CHOICES, type RunApproval } from "../trust/run_approvals.ts";
import { createChatApprovals } from "../assist/approvals.ts";

const ORIGIN = "http://app.test:4173";

const STEPS = [
  { step_no: 1, instruction: "Click Live Flights", goal: "Live Flights on", done_when: "Changi Airport", kind: "once" as const, way_hint: { skill: "Toggle Live Flights", inputs: {} } },
  { step_no: 2, instruction: "Select filter All", goal: "Filter set to All", done_when: "Changi Airport", kind: "once" as const, way_hint: { skill: "Select filter", inputs: {} } },
  { step_no: 3, instruction: "Show flight details", goal: "Flight details visible", done_when: "Changi Airport", kind: "once" as const, way_hint: { skill: "Show flight details", inputs: {} } },
];

type Sent = { kind: string; payload: Record<string, unknown> };

function makeRig(o: { page?: string[]; pauseWaitMs?: number; skill?: (c: StepSkillCall) => StepSkillResult | Promise<StepSkillResult> } = {}) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const skillCalls: StepSkillCall[] = [];
  const page = { lines: o.page ?? ['text "Changi Airport"'] };
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      return { stop_reason: "end", text: "Done." };
    },
  };
  const steps: StepPort = {
    runSkill: async (c) => {
      skillCalls.push(c);
      return o.skill ? o.skill(c) : { status: "done", message: "Done." };
    },
    look: async () => [...page.lines],
  };
  const mr = createMissionRunner({
    node: "effibit01",
    stepPauseMs: 0,
    pauseWaitMs: o.pauseWaitMs ?? 40,
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:r197",
    sender,
    steps,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const end = (task_id: string): Sent | undefined => sent.find((s) => (s.kind === "task.result" || s.kind === "task.blocked") && s.payload["task_id"] === task_id);
  return {
    sent,
    turns,
    skillCalls,
    page,
    runner,
    mr,
    progress,
    end,
    assign: (task_id: string, mission_id: string, body: Record<string, unknown>) =>
      runner.assign({
        task_id,
        run_id: `run-${task_id}`,
        mission_id,
        app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin: ORIGIN, name: "Map" },
        body: JSON.stringify({ mission_id, app_origin: ORIGIN, ...body }),
      } as never),
  };
}

type Answer = "approve" | "deny" | "skip" | { edit: string };

/** The owner on the working machine: answers each ask of `mission_id` in turn from `plan` (then Approve), and keeps every ask seen. */
function owner(mission_id: string, plan: Answer[] = []) {
  const seen: RunApproval[] = [];
  const decideAll = (): void => {
    for (const r of runApprovals.pending(mission_id)) {
      if (seen.includes(r)) continue;
      seen.push(r);
      const a = plan[seen.length - 1] ?? "approve";
      if (typeof a === "object") assert.ok(runApprovals.decide(r.id, "edit", "cheng", a.edit), "Change is accepted on a step ask");
      else assert.ok(runApprovals.decide(r.id, a, "cheng"));
    }
  };
  const stop = runApprovals.onChange(decideAll);
  decideAll();
  return { seen, stop, steps: () => seen.filter((r) => r.kind === "step"), starts: () => seen.filter((r) => r.kind === "start") };
}

const planBody = (mode: string, extra: Record<string, unknown> = {}) => ({
  mode,
  plan_approved: true,
  instruction: "Do these 3 steps",
  steps: STEPS.map((s) => s.instruction),
  steps_meta: STEPS,
  ...extra,
});

test("R197 Apprentice: 3 steps ask 3 times on the working machine, and a changed step runs with the owner's text", async () => {
  const rig = makeRig();
  const o = owner("m-r197-app", ["approve", { edit: "Select filter Departures" }, "approve"]);
  try {
    await rig.assign("t-app", "m-r197-app", planBody("advisor"));
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.equal(o.seen.length, 3, "one ask per step, none at the start");
  assert.deepEqual(o.steps().map((r) => [r.step, r.steps, r.step_text, r.minion]), [
    [1, 3, "Click Live Flights", "effibit01"],
    [2, 3, "Select filter All", "effibit01"],
    [3, 3, "Show flight details", "effibit01"],
  ]);
  assert.equal(o.seen[1]!.state, "changed");
  assert.equal(o.seen[1]!.edited_text, "Select filter Departures");
  assert.equal(o.seen[1]!.decided_by, "cheng");
  // the changed step ran with the new text (to the agent, never the old step's skill)
  assert.deepEqual(rig.skillCalls.map((c) => c.name), ["Toggle Live Flights", "Show flight details"]);
  assert.ok(rig.turns.some((t) => String(t.text).includes("Do ONLY this step now: Select filter Departures")), "the edited text is the step the agent runs");
  assert.ok(!rig.turns.some((t) => String(t.text).includes("Select filter All")), "the old text never runs");
  assert.ok(rig.progress().some((t) => t.includes("Step 2 of 3 changed by you: Select filter Departures")));
  const end = rig.end("t-app");
  assert.equal(end?.kind, "task.result");
  const results = end!.payload["step_results"] as Array<Record<string, unknown>>;
  assert.equal(results[1]!["instruction"], "Select filter Departures");
  assert.equal(results[1]!["edited_by"], "owner", "the change is recorded as the owner's");
  assert.equal(results[1]!["edited_from"], "Select filter All");
  assert.equal(results[0]!["edited_by"], undefined);
});

test("R197 Apprentice: Skip passes a step without running it, Stop ends the run before the next one", async () => {
  const rig = makeRig();
  const o = owner("m-r197-skip", ["skip", "deny"]);
  try {
    await rig.assign("t-skip", "m-r197-skip", planBody("advisor"));
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.equal(o.seen.length, 2);
  assert.equal(o.seen[0]!.state, "skipped");
  assert.equal(rig.skillCalls.length, 0, "a skipped step and a stopped one never run");
  assert.ok(rig.progress().some((t) => t.includes("Skipping step 1 of 3 as you said")));
  const end = rig.end("t-skip");
  assert.equal(end?.kind, "task.blocked");
  assert.equal(end!.payload["block_reason"], "owner_stopped");
});

test("R197 Apprentice: a chat-work task passes the same gate (one ask per step, Agent Chat skips no approval)", async () => {
  const rig = makeRig();
  const o = owner("m-r197-chat");
  try {
    await rig.assign("t-chat", "m-r197-chat", { mode: "advisor", chat_work: true, instruction: "Do 2 steps", steps: STEPS.slice(0, 2).map((s) => s.instruction), steps_meta: STEPS.slice(0, 2) });
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.equal(o.steps().length, 2);
  assert.equal(o.starts().length, 0);
  assert.equal(rig.skillCalls.length, 2);
});

test("R197 Apprentice: approvals are per run, never cached per mission (a second run asks again)", async () => {
  const rig = makeRig();
  const o = owner("m-r197-again");
  try {
    await rig.assign("t-again-1", "m-r197-again", planBody("advisor", { steps: [STEPS[0]!.instruction], steps_meta: [STEPS[0]] }));
    await rig.runner.idle();
    await rig.assign("t-again-2", "m-r197-again", planBody("advisor", { steps: [STEPS[0]!.instruction], steps_meta: [STEPS[0]] }));
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.deepEqual(o.seen.map((r) => r.task_id), ["t-again-1", "t-again-2"]);
});

test("R197 Apprentice: a one-turn task (no planned steps) asks once at its start", async () => {
  const rig = makeRig();
  const o = owner("m-r197-one");
  try {
    await rig.assign("t-one", "m-r197-one", { mode: "advisor", chat_work: true, instruction: "Look at the map" });
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.equal(o.starts().length, 1);
  assert.equal(rig.end("t-one")?.kind, "task.result");
});

test("R197 Operator: exactly one ask on the working machine at the start of the run, none per step", async () => {
  for (const [label, body] of [
    ["plan", planBody("operator")],
    ["chat work", { mode: "operator", chat_work: true, instruction: "Do these 3 steps", steps: STEPS.map((s) => s.instruction), steps_meta: STEPS }],
  ] as const) {
    const mission = `m-r197-op-${label.replace(" ", "-")}`;
    const rig = makeRig();
    const o = owner(mission);
    try {
      await rig.assign(`t-op-${label}`, mission, body);
      await rig.runner.idle();
      // a second run of the same mission needs a new approval
      await rig.assign(`t-op-${label}-2`, mission, body);
      await rig.runner.idle();
    } finally {
      o.stop();
    }
    assert.equal(o.starts().length, 2, `${label}: one ask per run`);
    assert.equal(o.steps().length, 0, `${label}: no ask per step`);
    assert.equal(o.starts()[0]!.minion, "effibit01");
    assert.equal(rig.skillCalls.length, 6);
    assert.ok(rig.progress().some((t) => t.startsWith("Waiting for the owner's approval on effibit01 (Operator mode")));
  }
});

test("R197 Operator: a failed step still asks Retry / Skip / Stop", async () => {
  const rig = makeRig({ page: ['text "Nothing matched"'], pauseWaitMs: 30 });
  const o = owner("m-r197-op-fail");
  try {
    await rig.assign("t-op-fail", "m-r197-op-fail", planBody("operator", { steps: [STEPS[0]!.instruction], steps_meta: [STEPS[0]] }));
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.ok(rig.progress().some((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t)));
});

test("R197 Supervisor: no ask on the working machine; a failed step is retried once, then the run stops with a report line", async () => {
  const rig = makeRig({ page: ['text "Nothing matched"'], pauseWaitMs: 5000 });
  const o = owner("m-r197-sup");
  const t0 = Date.now();
  try {
    await rig.assign("t-sup", "m-r197-sup", planBody("supervisor"));
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.equal(o.seen.length, 0, "Supervisor asks nothing on the working machine");
  assert.ok(Date.now() - t0 < 4000, "no waiting question (the 5 s answer wait never starts)");
  const lines = rig.progress();
  assert.equal(lines.filter((t) => t.includes("Step 1 of 3 is not confirmed yet: trying a different way once.")).length, 1, "retried once");
  assert.ok(!lines.some((t) => /Retry/.test(t) && /Skip/.test(t)), "no Retry / Skip / Stop question");
  assert.ok(lines.some((t) => t.includes("Step 1 of 3 could not be confirmed after one retry") && t.includes("Supervisor")), `a report line, got: ${lines.join(" | ")}`);
  const end = rig.end("t-sup");
  assert.equal(end?.kind, "task.blocked");
  assert.equal(end!.payload["block_reason"], "step_unconfirmed");
  assert.equal(rig.skillCalls.filter((c) => c.name !== "Toggle Live Flights").length, 0, "the later steps never run");
});

test("R197 Supervisor: a plan with no failure runs every step without any ask", async () => {
  const rig = makeRig();
  const o = owner("m-r197-sup-ok");
  try {
    await rig.assign("t-sup-ok", "m-r197-sup-ok", planBody("supervisor"));
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.equal(o.seen.length, 0);
  assert.equal(rig.skillCalls.length, 3);
  assert.equal(rig.end("t-sup-ok")?.kind, "task.result");
});

test("R197: a mode change applies from the next step (Operator -> Apprentice mid-run)", async () => {
  const mission = "m-r197-switch";
  const rig = makeRig({
    skill: (c) => {
      if (c.name === "Toggle Live Flights") runApprovals.setMissionMode(mission, "advisor"); // the overlord's mission.mode push
      return { status: "done", message: "Done." };
    },
  });
  runApprovals.setMissionMode(mission, "operator");
  const o = owner(mission);
  try {
    await rig.assign("t-switch", mission, planBody("operator"));
    await rig.runner.idle();
  } finally {
    o.stop();
  }
  assert.equal(o.starts().length, 1, "Operator's start ask");
  assert.deepEqual(o.steps().map((r) => r.step), [2, 3], "Apprentice from the next step on");
});

test("R197: Stop while a step waits for its approval ends the run and closes the ask", async () => {
  const rig = makeRig();
  const mission = "m-r197-halt";
  let asked: RunApproval | undefined;
  const un = runApprovals.onChange(() => {
    const p = runApprovals.pending(mission)[0];
    if (p && !asked) {
      asked = p;
      queueMicrotask(() => rig.mr.stopTask("t-halt"));
    }
  });
  try {
    await rig.assign("t-halt", mission, planBody("advisor"));
    await rig.runner.idle();
  } finally {
    un();
  }
  assert.equal(asked?.state, "cancelled");
  assert.equal(rig.skillCalls.length, 0);
  assert.equal(rig.end("t-halt")?.payload["block_reason"], "owner_stopped");
});

test("R197: a step ask takes Approve, Change (with the new text), Skip and Stop; a start ask only Approve / Deny", async () => {
  const ra = createRunApprovals();
  const step = ra.request({ mission_id: "m", task_id: "t1", minion: "n", what: "Step 1 of 2: A", kind: "step", step: 1, steps: 2, step_text: "A" });
  assert.deepEqual(step.approval.choices, ["approve", "edit", "skip", "deny"]);
  assert.equal(ra.decide(step.approval.id, "edit", "cheng", "   "), false, "Change needs the new text");
  assert.equal(ra.decide(step.approval.id, "edit", "cheng", "B"), true);
  assert.equal(await step.decision, "edit");
  assert.equal(ra.get(step.approval.id)?.edited_text, "B");
  const start = ra.request({ mission_id: "m", task_id: "t2", minion: "n", what: "x", kind: "start" });
  assert.equal(ra.decide(start.approval.id, "edit", "cheng", "B"), false);
  assert.equal(ra.decide(start.approval.id, "skip", "cheng"), false);
  assert.equal(ra.decide(start.approval.id, "approve", "cheng"), true);
});

test("R197: the chat approval route (assist/approvals.ts) accepts Change with the owner's text and Skip for a step ask", async () => {
  const ra = createRunApprovals();
  const chat = createChatApprovals({ runApprovals: ra, decide: async () => undefined, timer: () => () => undefined });
  const a = ra.request({ mission_id: "m", task_id: "t1", minion: "n", what: "Step 1 of 2: A", kind: "step", step: 1, steps: 2, step_text: "A" });
  await assert.rejects(chat.decide(a.approval.id, "change", "cheng"), /what the step should/i);
  const r = await chat.decide(a.approval.id, "change", "cheng", "Do B instead");
  assert.equal(r.state, "changed");
  assert.equal(await a.decision, "edit");
  assert.equal(ra.get(a.approval.id)?.edited_text, "Do B instead");
  const msg = chat.messages().find((m) => m.approval.request_id === a.approval.id)!;
  assert.match(msg.text, /Changed by you: Do B instead/);
  const b = ra.request({ mission_id: "m", task_id: "t2", minion: "n", what: "Step 2 of 2: C", kind: "step", step: 2, steps: 2, step_text: "C" });
  const pending = chat.messages().find((m) => m.approval.request_id === b.approval.id)!;
  assert.deepEqual(pending.approval.choices, ["approve", "change", "skip", "deny"]);
  assert.match(pending.text, /Approve, Change, Skip or Stop/);
  assert.equal((await chat.decide(b.approval.id, "skip", "cheng")).state, "skipped");
  assert.equal(await b.decision, "skip");
  // a start ask stays Approve / Deny
  const c = ra.request({ mission_id: "m", task_id: "t3", minion: "n", what: "x", kind: "start" });
  await assert.rejects(chat.decide(c.approval.id, "skip", "cheng"), /approve or deny/);
});

// ---- R197 probe & D15 wanted tests (merged from r197_modes_probe.test.ts) ----

/** Auto-approves any runApprovals raised for `missionId` and counts them. */
function trackApprovals(missionId: string): { count: () => number; stop: () => void } {
  const seen = new Set<string>();
  const decideAll = (): void => {
    for (const r of runApprovals.pending(missionId)) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      runApprovals.decide(r.id, "approve", "cheng");
    }
  };
  const unsub = runApprovals.onChange(decideAll);
  decideAll();
  return { count: () => seen.size, stop: unsub };
}

async function probeMode(mode: Mode): Promise<{
  mode: Mode;
  asksOn: "overlord" | "minion" | "none";
  planAsks: number;
  chatWorkAsks: number;
  secondChatWorkAsks: number;
  editSupported: "yes" | "no";
  stepsExecuted: number;
}> {
  const planMission = `m-plan-${mode}`;
  const rigPlan = makeRig();
  const planTracker = trackApprovals(planMission);
  try {
    await rigPlan.assign(`t-plan-${mode}`, planMission, planBody(mode));
    await rigPlan.runner.idle();
  } finally {
    planTracker.stop();
  }
  const planAsks = planTracker.count();

  const chatMission = `m-chat-${mode}`;
  const rigChat = makeRig();
  const chatTracker = trackApprovals(chatMission);
  let chatWorkAsks = 0;
  let secondChatWorkAsks = 0;
  try {
    await rigChat.assign(`t-chat-1-${mode}`, chatMission, {
      mode,
      chat_work: true,
      instruction: "Do these 3 steps",
      steps: STEPS.map((s) => s.instruction),
      steps_meta: STEPS,
    });
    await rigChat.runner.idle();
    chatWorkAsks = chatTracker.count();

    await rigChat.assign(`t-chat-2-${mode}`, chatMission, {
      mode,
      chat_work: true,
      instruction: "Do another step",
      steps: [STEPS[0]!.instruction],
      steps_meta: [STEPS[0]!],
    });
    await rigChat.runner.idle();
    secondChatWorkAsks = chatTracker.count() - chatWorkAsks;
  } finally {
    chatTracker.stop();
  }

  const editSupported: "yes" | "no" = mode === "advisor" && STEP_CHOICES.includes("edit") ? "yes" : "no";
  const asksOn: "overlord" | "minion" | "none" = planAsks > 0 ? "minion" : "none";

  return {
    mode,
    asksOn,
    planAsks,
    chatWorkAsks,
    secondChatWorkAsks,
    editSupported,
    stepsExecuted: rigPlan.skillCalls.length,
  };
}

test("R197 probe: record what Apprentice (advisor), Operator and Supervisor do on a 3-step plan", async () => {
  const results = new Map<Mode, Awaited<ReturnType<typeof probeMode>>>();
  for (const mode of ["advisor", "operator", "supervisor"] as const) {
    const r = await probeMode(mode);
    results.set(mode, r);
    console.log(
      `R197 mode=${r.mode} asks_on=${r.asksOn} asks=${r.planAsks} edit=${r.editSupported} chat_work_asks=${r.chatWorkAsks}`,
    );
  }

  const adv = results.get("advisor")!;
  assert.equal(adv.stepsExecuted, 3);
  assert.equal(adv.asksOn, "minion");
  assert.equal(adv.planAsks, 3, "advisor asks before each of the 3 steps, even after the plan card");
  assert.equal(adv.chatWorkAsks, 3, "chat work passes the same per-step gate");
  assert.equal(adv.secondChatWorkAsks, 1, "a second run asks again (no per-mission cache)");
  assert.equal(adv.editSupported, "yes", "a step can be changed before it runs");

  const op = results.get("operator")!;
  assert.equal(op.stepsExecuted, 3);
  assert.equal(op.asksOn, "minion");
  assert.equal(op.planAsks, 1, "operator asks once at the start of the run");
  assert.equal(op.chatWorkAsks, 1, "operator chat work asks once too");
  assert.equal(op.secondChatWorkAsks, 1, "a second run asks again");

  const sup = results.get("supervisor")!;
  assert.equal(sup.stepsExecuted, 3);
  assert.equal(sup.asksOn, "none");
  assert.equal(sup.planAsks, 0);
  assert.equal(sup.chatWorkAsks, 0);
  assert.equal(sup.secondChatWorkAsks, 0);
});

test("R197 probe: Supervisor does not pause with Retry / Skip / Stop on an unconfirmed step: it retries once and stops with a report", async () => {
  const rig = makeRig({
    page: ['text "Nothing matched"'],
    pauseWaitMs: 30,
  });
  await rig.assign("t-sup-fail", "m-sup-fail", {
    mode: "supervisor",
    plan_approved: true,
    instruction: "Do step 1",
    steps: [STEPS[0]!.instruction],
    steps_meta: [STEPS[0]!],
  });
  await rig.runner.idle();
  const progress = rig.progress();
  assert.ok(!progress.some((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t)), `no question in supervisor mode, got: ${progress.join(" | ")}`);
  assert.ok(progress.some((t) => /could not be confirmed after one retry/.test(t)));
  const end = rig.end("t-sup-fail");
  assert.equal(end?.kind, "task.blocked");
  assert.equal(end?.payload["block_reason"], "step_unconfirmed");
});

test("R197 wanted (Apprentice): asks on the working machine before every step of a 3-step plan and allows changing the step before it runs", async () => {
  const rig = makeRig();
  const mission = "m-want-adv";
  let n = 0;
  const un = runApprovals.onChange(() => {
    for (const r of runApprovals.pending(mission)) {
      n += 1;
      if (r.step === 2) runApprovals.decide(r.id, "edit", "cheng", "Select filter Arrivals");
      else runApprovals.decide(r.id, "approve", "cheng");
    }
  });
  try {
    await rig.assign("t-want-adv", mission, planBody("advisor"));
    await rig.runner.idle();
  } finally {
    un();
  }
  assert.equal(n, 3);
  assert.ok(rig.turns.some((t) => String(t.text).includes("Select filter Arrivals")));
});

test("R197 wanted (Apprentice): chat-work tasks pass the same per-step gate and approvals are per run, not cached per mission", async () => {
  const r = await probeMode("advisor");
  assert.equal(r.chatWorkAsks, 3);
  assert.equal(r.secondChatWorkAsks, 1);
});

test("R197 wanted (Operator): asks exactly once on the working machine at the start of the run (including chat-work), 0 times per step", async () => {
  const r = await probeMode("operator");
  assert.equal(r.planAsks, 1);
  assert.equal(r.chatWorkAsks, 1);
});

test("R197 wanted (Supervisor): no ask on the working machine; a failed step retries once then stops with a report line (no Retry/Skip/Stop)", async () => {
  const rig = makeRig({ page: ['text "Nothing matched"'], pauseWaitMs: 5000 });
  const t = trackApprovals("m-want-sup");
  try {
    await rig.assign("t-want-sup", "m-want-sup", { mode: "supervisor", plan_approved: true, instruction: "Do step 1", steps: [STEPS[0]!.instruction], steps_meta: [STEPS[0]!] });
    await rig.runner.idle();
  } finally {
    t.stop();
  }
  assert.equal(t.count(), 0);
  const progress = rig.progress();
  assert.equal(progress.filter((p) => /trying a different way once/.test(p)).length, 1);
  assert.ok(progress.some((p) => /run stops here \(Supervisor mode/.test(p)));
});
