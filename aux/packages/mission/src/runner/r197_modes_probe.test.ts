// R197 probe (v1.1.1 D15, docs/spec/05-design.md): records what Apprentice (advisor), Operator and Supervisor do today
// on the real MissionRunner + TaskRunner with a stub pane and a 3-step plan, for both a plan-card task and a chat-work task.
// No product code is changed here; wanted behaviour is recorded as node:test todo tests for D16.
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { type StepPort, type StepSkillCall, type StepSkillResult } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";
import { type Mode } from "../trust/modes.ts";
import { runApprovals } from "../trust/run_approvals.ts";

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

  // RunDecision is strictly "approve" | "deny" — no step edit/change is supported
  const editSupported = "no" as const;
  const asksOn: "overlord" | "minion" | "none" = planAsks > 0 ? "minion" : "overlord";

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

test("R197 probe: record what Apprentice (advisor), Operator and Supervisor do today on a 3-step plan", async () => {
  const results = new Map<Mode, Awaited<ReturnType<typeof probeMode>>>();
  for (const mode of ["advisor", "operator", "supervisor"] as const) {
    const r = await probeMode(mode);
    results.set(mode, r);
    console.log(
      `R197 mode=${r.mode} asks_on=${r.asksOn} asks=${r.planAsks} edit=${r.editSupported} chat_work_asks=${r.chatWorkAsks}`,
    );
  }

  // Apprentice (advisor):
  // - After plan_approved: true (plan card), asks 0 times on the working machine.
  // - Even on chat_work (no plan_approved), asks only once at task start (cached per mission+mode), not before every step.
  const adv = results.get("advisor")!;
  assert.equal(adv.stepsExecuted, 3);
  assert.equal(adv.planAsks, 0, "advisor skips minion approval when plan_approved=true");
  assert.equal(adv.chatWorkAsks, 1, "advisor asks once at start of chat_work task, not 3 times (once per step)");
  assert.equal(adv.secondChatWorkAsks, 0, "advisor approval is cached per mission+mode (run.ts ~599)");
  assert.equal(adv.editSupported, "no", "runApprovals has no step edit/change decision");

  // Operator:
  // - Asks 0 times on the working machine (single approval is on the overlord plan card; chat_work skips it too).
  const op = results.get("operator")!;
  assert.equal(op.stepsExecuted, 3);
  assert.equal(op.planAsks, 0, "operator asks 0 times on the working machine");
  assert.equal(op.chatWorkAsks, 0, "operator chat_work asks 0 times on the working machine");
  assert.equal(op.editSupported, "no");

  // Supervisor:
  // - Asks 0 times before running on the working machine.
  const sup = results.get("supervisor")!;
  assert.equal(sup.stepsExecuted, 3);
  assert.equal(sup.planAsks, 0, "supervisor asks 0 times before running");
  assert.equal(sup.chatWorkAsks, 0, "supervisor chat_work asks 0 times");
  assert.equal(sup.editSupported, "no");
});

test("R197 probe: Supervisor still pauses and asks Retry / Skip / Stop on the minion when a step is unconfirmed", async () => {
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
  assert.ok(
    progress.some((t) => /Retry/.test(t) && /Skip/.test(t) && /Stop/.test(t)),
    `expected Retry/Skip/Stop pause in supervisor mode, got: ${progress.join(" | ")}`,
  );
});

// Wanted behaviour (to be implemented in D16):
test(
  "R197 wanted (Apprentice): asks on the working machine before every step of a 3-step plan and allows changing the step before it runs",
  { todo: "D16: per-step Apprentice approval on working machine with step edit" },
  () => {},
);

test(
  "R197 wanted (Apprentice): chat-work tasks pass the same per-step gate and approvals are per run, not cached per mission",
  { todo: "D16: remove mission-level approval cache and gate chat-work tasks" },
  () => {},
);

test(
  "R197 wanted (Operator): asks exactly once on the working machine at the start of the run (including chat-work), 0 times per step",
  { todo: "D16: single working-machine start approval for Operator" },
  () => {},
);

test(
  "R197 wanted (Supervisor): no ask on the working machine; a failed step retries once then stops with a report line (no Retry/Skip/Stop)",
  { todo: "D16: auto-retry once then stop without #pause in Supervisor mode" },
  () => {},
);
