// R154 in the runner: before the agent works a page step on a pane, a dialog over the page is closed with a close-only control (the port's `uncover`),
// the chat line says what was pressed, a dialog that stays is told to the agent with the reason, it is looked at once per task and pane, and a failing
// check never stops the step. Same rig as r158_step_try (real mission runner on the real TaskRunner; fake host, sender, agent and step port).
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";

import { APP, APP_NAME, LIVE, LIVE_PAGE_69, LIVE_PAGE_76 } from "../learn/r158_changi.test-util.ts";
import { createMissionRunner } from "./run.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

type Sent = { kind: string; payload: Record<string, unknown> };

function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort; pauseWaitMs?: number; resumeFrom?: number }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: o.steps,
    pauseWaitMs: o.pauseWaitMs ?? 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (steps_meta: unknown[], task_id = "t1") =>
    runner.assign({ task_id, run_id: `run-${task_id}`, mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin: APP, name: APP_NAME }, body: JSON.stringify({ mission_id: "mis-1", app_origin: APP, instruction: "do the steps", ...(o.resumeFrom ? { resume_from_step: o.resumeFrom } : {}), steps: steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta }) } as never);
  const progress = (): Sent[] => sent.filter((s) => s.kind === "task.progress");
  const lines = (): string[] => progress().map((s) => String(s.payload["text"] ?? ""));
  const tries = (): Array<Record<string, unknown>> => progress().flatMap((s) => (s.payload["step_try"] ? [s.payload["step_try"] as Record<string, unknown>] : []));
  const blocked = (): Record<string, unknown> | undefined => sent.find((s) => s.kind === "task.blocked")?.payload;
  return { mr, runner, sent, turns, assign, progress, lines, tries, blocked };
}


const SAID = "I switched the Live Flights layer: the data layers panel shows Live Flights: FALLBACK with 69 aircraft. Step done: yes";
const PAGE = ['page "God\'s Eye View"', 'heading "Data layers"', ...LIVE_PAGE_69];
const LEARNED = [{ want: LIVE.done_when, shows: LIVE_PAGE_76 }];
const liveStep = (extra: Record<string, unknown> = {}) => ({ instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, kind: "once", way_hint: "agent", ...extra });

test("R154: the agent's page step starts only after the cover check closed a dialog; the chat line says what was pressed", async () => {
  const order: string[] = [];
  const r = rig({
    agent: async () => (order.push("agent"), { stop_reason: "end", text: SAID }),
    steps: { look: async () => [...PAGE], uncover: async (p) => (order.push(`uncover:${p.pane_id}`), { cleared: ["Close"] }) },
  });
  await r.assign([liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.deepEqual(order.slice(0, 2), ["uncover:pane-1", "agent"], order.join(","));
  assert.ok(r.lines().some((l) => /^Step 1 of 1 · closed a screen over the page first: pressed "Close"/.test(l)), r.lines().join("\n"));
});

test("R154: a dialog that stays is told to the agent with the reason (and in the chat); the step still runs", async () => {
  const note = 'A dialog ("Choose your mode") is open over the page and I did not close it: none of its controls only closes it ("NEXT"). If it is in your way, deal with it the way the app allows.';
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], uncover: async () => ({ cleared: [], note }) } });
  await r.assign([liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
  assert.ok(r.turns[0]!.text.includes('A dialog ("Choose your mode") is open over the page and I did not close it'), r.turns[0]!.text);
  assert.ok(r.lines().some((l) => /a dialog is still over the page: A dialog \("Choose your mode"\)/.test(l)), r.lines().join("\n"));
});

test("R154: the cover check runs once per task and pane (a dialog a later step's own work opens is never closed)", async () => {
  let n = 0;
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], uncover: async () => (n++, { cleared: [] }) } });
  await r.assign([liveStep({ done_shows: LEARNED }), liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.equal(r.turns.length, 2, r.lines().join("\n"));
  assert.equal(n, 1);
});

test("R154: a cover check that throws never stops the step", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], uncover: async () => { throw new Error("pane gone"); } } });
  await r.assign([liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
  assert.ok(r.lines().some((l) => /^Step 1 of 1 confirmed/.test(l)), r.lines().join("\n"));
});

test("R154: a port without a cover check runs the step as before", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE] } });
  await r.assign([liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
  assert.ok(!r.lines().some((l) => /closed a screen|still over the page/.test(l)));
});

test("R154 F8: the agent is told what was closed (so it can open it again)", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], uncover: async () => ({ cleared: ["Skip tour"] }) } });
  await r.assign([liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
  assert.ok(r.turns[0]!.text.includes('Before you started I closed a screen over the page (pressed "Skip tour")'), r.turns[0]!.text);
});

test("R154 F8: not after an earlier step ran (the first page action only), even when that step was an agent step", async () => {
  let n = 0;
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], uncover: async () => (n++, { cleared: [] }) } });
  await r.assign([liveStep({ done_shows: LEARNED }), liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.equal(n, 1, "once, before step 1 only");
});

test("R154 F8: not in a Continue / resume task (the page is where the earlier work left it)", async () => {
  let n = 0;
  const r = rig({ resumeFrom: 2, agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], uncover: async () => (n++, { cleared: [] }) } });
  await r.assign([liveStep({ done_shows: LEARNED }), liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  assert.equal(r.turns.length, 1, r.lines().join("\n"));
  assert.equal(n, 0);
});

test("R154 F8: not in a later task of the same mission on the same pane (once per mission and pane)", async () => {
  let n = 0;
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID }), steps: { look: async () => [...PAGE], uncover: async () => (n++, { cleared: [] }) } });
  await r.assign([liveStep({ done_shows: LEARNED })]);
  await r.runner.idle();
  await r.assign([liveStep({ done_shows: LEARNED })], "t2");
  await r.runner.idle();
  assert.equal(n, 1);
});
