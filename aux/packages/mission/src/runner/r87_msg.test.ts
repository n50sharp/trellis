// R87 (v0.11.2): a task that stops on a cap ends task.blocked with one plain line in detail, plus step and steps as numbers.
// Real mission runner on the real TaskRunner; a fake host, sender and agent at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

type Sent = { kind: string; payload: Record<string, unknown> };

async function runTask(
  body: Record<string, unknown>,
  turn: (io: TurnIO, req: MissionTurnRequest) => Promise<MissionTurnOutcome>,
): Promise<{ sent: Sent[]; turns: MissionTurnRequest[] }> {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req, io) => {
      turns.push(req);
      return turn(io, req);
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const origin = "http://app.test:4173";
  await runner.assign({
    task_id: "t1",
    run_id: "run-t1",
    mission_id: "mis-1",
    app_id: "app-1",
    app: { app_id: "app-1", source: "web", origin, name: "Tracker" },
    body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the work", ...body }),
  } as never);
  await runner.idle();
  return { sent, turns };
}

const STEPS = ["Open the tracker", "Fill in the sign-up form and submit it", "Check the email", "Click the link", "Log out"];
const blocked = (sent: Sent[]): Record<string, unknown> => sent.find((s) => s.kind === "task.blocked")!.payload;

test("a wall_cap run on step 2 of 5 ends with the plain detail line, step and steps as numbers", async () => {
  const { sent } = await runTask({ steps: STEPS }, async (io) => {
    await io.step({ summary: "Step 1: opened the tracker", tools: ["pane_open"] });
    await io.step({ summary: "Step 2: typing in the form", tools: ["pane_act"] });
    await io.step({ summary: "still on Step 2: waiting for the page" }); // not at the start: ignored
    return { stop_reason: "wall_cap", detail: "wall time cap (3000s) reached" };
  });
  const p = blocked(sent);
  assert.equal(p["block_reason"], "wall_cap");
  assert.equal(p["detail"], "Ran out of time on step 2 of 5 (Fill in the sign-up form and submit it) after 50 minutes");
  assert.equal(p["step"], 2);
  assert.equal(p["steps"], 5);
});

test("the highest Step N seen wins; an older number later does not lower it", async () => {
  const { sent } = await runTask({ steps: STEPS }, async (io) => {
    await io.step({ summary: "Step 3: reading the mail" });
    await io.step({ summary: "Step 1: going back to check" });
    return { stop_reason: "turn_cap", detail: "turns cap (40) reached" };
  });
  const p = blocked(sent);
  assert.equal(p["detail"], "Used all its model calls on step 3 of 5 (Check the email)");
  assert.equal(p["step"], 3);
});

test("no Step N note seen: step 1", async () => {
  const { sent } = await runTask({ steps: STEPS }, async (io) => {
    await io.step({ summary: "opened the tracker" });
    return { stop_reason: "tool_cap" };
  });
  const p = blocked(sent);
  assert.equal(p["detail"], "Used all its tool calls on step 1 of 5 (Open the tracker)");
  assert.equal(p["step"], 1);
  assert.equal(p["steps"], 5);
});

test("a number above the step count is clamped to the last step", async () => {
  const { sent } = await runTask({ steps: STEPS.slice(0, 3) }, async (io) => {
    await io.step({ summary: "Step 9: lost count" });
    return { stop_reason: "token_cap" };
  });
  assert.equal(blocked(sent)["detail"], "Hit its token limit on step 3 of 3 (Check the email)");
});

test("an agent that throws ends with 'Stopped with an error on step N of M: reason'", async () => {
  const { sent } = await runTask({ steps: STEPS }, async (io) => {
    await io.step({ summary: "Step 2: working" });
    throw new Error("model unreachable");
  });
  const p = blocked(sent);
  assert.equal(p["block_reason"], "agent_crash");
  assert.equal(p["detail"], "Stopped with an error on step 2 of 5: model unreachable");
});

test("a task with no steps list counts as step 1 of 1 and names the instruction", async () => {
  const { sent } = await runTask({}, async () => ({ stop_reason: "turn_cap" }));
  const p = blocked(sent);
  assert.equal(p["detail"], "Used all its model calls on step 1 of 1 (do the work)");
  assert.equal(p["steps"], 1);
});

test("the owner's clean-up step is not counted in M", async () => {
  const { sent } = await runTask({ steps: [...STEPS.slice(0, 2), "Close everything"], cleanup_last: true }, async () => ({ stop_reason: "tool_cap" }));
  assert.equal(blocked(sent)["steps"], 2);
});

test("a capability gap keeps its own detail (no cap line)", async () => {
  const { sent } = await runTask({ steps: STEPS }, async () => ({ stop_reason: "end", capability_gap: "needs a picture-reading model" }));
  const p = blocked(sent);
  assert.equal(p["block_reason"], "capability_gap");
  assert.equal(p["detail"], "needs a picture-reading model");
  assert.equal("step" in p, false);
});

test("the turn text asks the agent to start each progress note with 'Step N:'", async () => {
  const { turns } = await runTask({ steps: STEPS }, async () => ({ stop_reason: "end", text: "ok" }));
  assert.match(turns[0]!.text, /start (each|every) progress note with "Step N:"/i);
});

// ---- where the owner reads it: the mission chat, the alert and the task card ----
import { projectChat, type ChatEvent } from "../chat/project.ts";
import { alertFor } from "../chat/alerts.ts";
import { projectKanban, type KanbanEvent } from "../kanban/project.ts";

const LINE = "Ran out of time on step 2 of 5 (Fill in the sign-up form and submit it) after 50 minutes";
const chatEv = (kind: string, payload: Record<string, unknown>): ChatEvent => ({ seq: 1, event_id: "e1", kind, payload });
const chatOf = (payload: Record<string, unknown>) =>
  projectChat([chatEv("task_blocked", payload)], { task: (id) => ({ task_id: id, mission_id: "m1", assignee: "minion:m-a" }) }, { mission_id: "m1" });

test("chat: task_blocked on a cap shows the plain line, not 'blocked: wall_cap'", () => {
  const [m] = chatOf({ task_id: "t1", block_reason: "wall_cap", detail: LINE, step: 2, steps: 5 });
  assert.equal(m!.type, "alert");
  assert.equal(m!.text, LINE);
});

test("chat: a block without detail shows today's text", () => {
  const [m] = chatOf({ task_id: "t1", block_reason: "wall_cap" });
  assert.equal(m!.text, "task t1 blocked: wall_cap");
});

test("chat: a capability gap keeps today's text with its need", () => {
  const [m] = chatOf({ task_id: "t1", block_reason: "capability_gap", detail: "needs a picture-reading model" });
  assert.equal(m!.text, "task t1 blocked: capability_gap (needs a picture-reading model)");
});

test("alert: the reason is the plain line on a cap, today's words otherwise", () => {
  assert.equal(alertFor(chatEv("task_blocked", { task_id: "t1", block_reason: "wall_cap", detail: LINE }), "m1")!.reason, LINE);
  assert.equal(alertFor(chatEv("task_blocked", { task_id: "t1", block_reason: "wall_cap" }), "m1")!.reason, "blocked: wall_cap");
  assert.equal(alertFor(chatEv("task_blocked", { task_id: "t1", block_reason: "capability_gap", detail: "x" }), "m1")!.reason, "blocked: capability_gap");
});

const kev = (seq: number, kind: string, payload: Record<string, unknown>): KanbanEvent => ({ seq, event_id: `k${seq}`, kind, ts: "2026-12-01T10:00:00Z", payload });
const boardWith = (blocked: Record<string, unknown>) =>
  projectKanban(
    [kev(1, "task_assigned", { task_id: "t1", idempotency_key: "t1", title: "do t1", assignee: "minion:m1", mission_id: "M1" }), kev(2, "task_claimed", { task_id: "t1", run_id: "r1", claimed_by: "m1" }), kev(3, "task_blocked", { task_id: "t1", ...blocked })],
    "M1",
  );

test("kanban: the card keeps block_detail next to block_reason", () => {
  const card = boardWith({ block_reason: "wall_cap", detail: LINE, step: 2, steps: 5 }).columns.needs_you[0]!;
  assert.equal(card.block_reason, "wall_cap");
  assert.equal(card.block_detail, LINE);
});

test("kanban: no detail, no block_detail; a capability gap's need is not a cap line", () => {
  assert.equal("block_detail" in boardWith({ block_reason: "wall_cap" }).columns.needs_you[0]!, false);
  assert.equal("block_detail" in boardWith({ block_reason: "capability_gap", detail: "needs x" }).columns.needs_you[0]!, false);
});
