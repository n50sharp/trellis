// R197 probe (v1.1.1 D15, docs/spec/05-design.md): records what Apprentice (advisor), Operator and Supervisor do today
// on the real MissionRunner + TaskRunner with a stub pane and a 3-step plan, for both a plan-card task and a chat-work task.
// D16 (R197) built the wanted behaviour: the probe now records it, and D15's todo tests are normal tests
// (the end-to-end proof is r197_modes.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { type StepPort, type StepSkillCall, type StepSkillResult } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";
import { type Mode } from "../trust/modes.ts";
import { runApprovals, STEP_CHOICES } from "../trust/run_approvals.ts";

const ORIGIN = "http://app.test:4173";

const THREE_STEPS = [
  {
    step_no: 1,
    instruction: "Click Live Flights",
    goal: "Live Flights on",
    done_when: "Changi Airport",
    kind: "once" as const,
    way_hint: { skill: "Toggle Live Flights", inputs: {} },
  },
  {
    step_no: 2,
    instruction: "Select filter All",
    goal: "Filter set to All",
    done_when: "Changi Airport",
    kind: "once" as const,
    way_hint: { skill: "Select filter", inputs: {} },
  },
  {
    step_no: 3,
    instruction: "Show flight details",
    goal: "Flight details visible",
    done_when: "Changi Airport",
    kind: "once" as const,
    way_hint: { skill: "Show flight details", inputs: {} },
  },
];

interface ProbeRig {
  sent: Array<{ kind: string; payload: Record<string, unknown> }>;
  turns: MissionTurnRequest[];
  skillCalls: StepSkillCall[];
  runner: minion.TaskRunner;
  mr: ReturnType<typeof createMissionRunner>;
  page: { lines: string[] };
  assign(taskId: string, missionId: string, body: Record<string, unknown>): Promise<void>;
}

function makeProbeRig(o: {
  page?: string[];
  pauseWaitMs?: number;
  skill?: (c: StepSkillCall) => StepSkillResult | Promise<StepSkillResult>;
} = {}): ProbeRig {
  const sent: ProbeRig["sent"] = [];
  const turns: MissionTurnRequest[] = [];
  const skillCalls: StepSkillCall[] = [];
  const page = { lines: o.page ?? ['text "Changi Airport"'] };
  const sender: minion.FleetSender = {
    send: async (kind, payload) => {
      sent.push({ kind, payload });
    },
  };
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
    host: {
      open: async () => ({ pane_id: "pane-1" }),
      close: async () => undefined,
      closeMission: async () => [],
    },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:probe",
    sender,
    steps,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({
      listAgents: async () => [{ agent: "m1" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async () => undefined,
    }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  return {
    sent,
    turns,
    skillCalls,
    runner,
    mr,
    page,
    assign: (taskId, missionId, body) =>
      runner.assign({
        task_id: taskId,
        run_id: `run-${taskId}`,
        mission_id: missionId,
        app_id: "app-1",
        app: { app_id: "app-1", source: "web", origin: ORIGIN, name: "Map" },
        body: JSON.stringify({ mission_id: missionId, app_origin: ORIGIN, ...body }),
      } as never),
  };
}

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
  // 1. Plan-card task (3-step plan, plan_approved: true as stamped by missionStart after overlord plan card)
  const planMission = `m-plan-${mode}`;
  const rigPlan = makeProbeRig();
  const planTracker = trackApprovals(planMission);
  try {
    await rigPlan.assign(`t-plan-${mode}`, planMission, {
      mode,
      plan_approved: true,
      instruction: "Do these 3 steps",
      steps: THREE_STEPS.map((s) => s.instruction),
      steps_meta: THREE_STEPS,
    });
    await rigPlan.runner.idle();
  } finally {
    planTracker.stop();
  }
  const planAsks = planTracker.count();

  // 2. Chat-work task (3-step plan, chat_work: true, no plan_approved)
  const chatMission = `m-chat-${mode}`;
  const rigChat = makeProbeRig();
  const chatTracker = trackApprovals(chatMission);
  let chatWorkAsks = 0;
  let secondChatWorkAsks = 0;
  try {
    await rigChat.assign(`t-chat-1-${mode}`, chatMission, {
      mode,
      chat_work: true,
      instruction: "Do these 3 steps",
      steps: THREE_STEPS.map((s) => s.instruction),
      steps_meta: THREE_STEPS,
    });
    await rigChat.runner.idle();
    chatWorkAsks = chatTracker.count();

    // A second chat-work task in the same mission tests whether approval is cached per mission+mode
    await rigChat.assign(`t-chat-2-${mode}`, chatMission, {
      mode,
      chat_work: true,
      instruction: "Do another step",
      steps: [THREE_STEPS[0]!.instruction],
      steps_meta: [THREE_STEPS[0]!],
    });
    await rigChat.runner.idle();
    secondChatWorkAsks = chatTracker.count() - chatWorkAsks;
  } finally {
    chatTracker.stop();
  }

  // R197: an Apprentice step ask takes Change (RunDecision "edit") with the owner's new step text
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

  // Apprentice (advisor): one ask on the working machine before EVERY step, plan card or chat work; never cached per mission.
  const adv = results.get("advisor")!;
  assert.equal(adv.stepsExecuted, 3);
  assert.equal(adv.asksOn, "minion");
  assert.equal(adv.planAsks, 3, "advisor asks before each of the 3 steps, even after the plan card");
  assert.equal(adv.chatWorkAsks, 3, "chat work passes the same per-step gate");
  assert.equal(adv.secondChatWorkAsks, 1, "a second run asks again (no per-mission cache)");
  assert.equal(adv.editSupported, "yes", "a step can be changed before it runs");

  // Operator: exactly one ask on the working machine at the start of each run, none per step.
  const op = results.get("operator")!;
  assert.equal(op.stepsExecuted, 3);
  assert.equal(op.asksOn, "minion");
  assert.equal(op.planAsks, 1, "operator asks once at the start of the run");
  assert.equal(op.chatWorkAsks, 1, "operator chat work asks once too");
  assert.equal(op.secondChatWorkAsks, 1, "a second run asks again");

  // Supervisor: the overlord plan approval is the only human step; nothing asks on the working machine.
  const sup = results.get("supervisor")!;
  assert.equal(sup.stepsExecuted, 3);
  assert.equal(sup.asksOn, "none");
  assert.equal(sup.planAsks, 0);
  assert.equal(sup.chatWorkAsks, 0);
  assert.equal(sup.secondChatWorkAsks, 0);
});

test("R197 probe: Supervisor does not pause with Retry / Skip / Stop on an unconfirmed step: it retries once and stops with a report", async () => {
  const rig = makeProbeRig({
    page: ['text "Nothing matched"'],
    pauseWaitMs: 30,
  });
  await rig.assign("t-sup-fail", "m-sup-fail", {
    mode: "supervisor",
    plan_approved: true,
    instruction: "Do step 1",
    steps: [THREE_STEPS[0]!.instruction],
    steps_meta: [THREE_STEPS[0]!],
  });
  await rig.runner.idle();
  const progress = rig.sent
    .filter((s) => s.kind === "task.progress")
    .map((s) => String(s.payload["text"] ?? ""));
  assert.ok(!progress.some((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t)), `no question in supervisor mode, got: ${progress.join(" | ")}`);
  assert.ok(progress.some((t) => /could not be confirmed after one retry/.test(t)));
  const end = rig.sent.find((s) => s.kind === "task.blocked");
  assert.equal(end?.payload["block_reason"], "step_unconfirmed");
});

// D15's wanted behaviour (todo until D16), now normal tests:
test("R197 wanted (Apprentice): asks on the working machine before every step of a 3-step plan and allows changing the step before it runs", async () => {
  const rig = makeProbeRig();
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
    await rig.assign("t-want-adv", mission, { mode: "advisor", plan_approved: true, instruction: "Do these 3 steps", steps: THREE_STEPS.map((s) => s.instruction), steps_meta: THREE_STEPS });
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
  const rig = makeProbeRig({ page: ['text "Nothing matched"'], pauseWaitMs: 5000 });
  const t = trackApprovals("m-want-sup");
  try {
    await rig.assign("t-want-sup", "m-want-sup", { mode: "supervisor", plan_approved: true, instruction: "Do step 1", steps: [THREE_STEPS[0]!.instruction], steps_meta: [THREE_STEPS[0]!] });
    await rig.runner.idle();
  } finally {
    t.stop();
  }
  assert.equal(t.count(), 0);
  const progress = rig.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  assert.equal(progress.filter((p) => /trying a different way once/.test(p)).length, 1);
  assert.ok(progress.some((p) => /run stops here \(Supervisor mode/.test(p)));
});
