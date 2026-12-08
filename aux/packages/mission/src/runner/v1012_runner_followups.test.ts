// v1.0.12 runner follow-ups: report steps stay chat-only; a report step must carry its data; the owner's Stop ends a task that is
// still opening (or arrives before it), and cuts a skill replay at once. Real mission runner on the real TaskRunner; fakes at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { chatOnlyStep, missingReportData, pageStateStep, type StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown>; at: number };
const once = (instruction: string, done_when = "", goal = "") => ({ instruction, goal, done_when, kind: "once" as const });
const STEP4 = "Read the aircraft markers around WSSS and pick out the departures. Record each one's callsign or flight number, altitude and heading, and post the list plus the count in the chat. Say plainly if the count is zero.";

function rig(o: { openGate?: Promise<void>; agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const cancels: string[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown>, at: Date.now() }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => (o.openGate && (await o.openGate), { pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: o.steps,
    pauseWaitMs: 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async (_a, s) => void cancels.push(s) }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (steps_meta: unknown[]) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "God's Eye View" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps: steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta }) } as never);
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const blocked = (): Record<string, unknown> | undefined => sent.find((s) => s.kind === "task.blocked")?.payload;
  return { mr, runner, sent, turns, cancels, assign, progress, blocked };
}


test("v1012: report steps stay chat-only; page steps are not", () => {
  const report: Array<[string, string]> = [
    ["Post the selected aircraft's flight number, altitude and heading in the chat", "the flight number is posted in the chat"],
    ["Report in the chat which data layers are enabled right now", "a chat line lists the enabled layers"],
    ["Summarise the findings in the mission chat: count, flight numbers, open questions", "a summary is posted in the chat"],
  ];
  for (const [i, d] of report) {
    assert.equal(pageStateStep(once(i, d)), false, i);
    assert.equal(chatOnlyStep(once(i, d)), true, i);
  }
  for (const i of ["Open the AI chat panel in God's Eye View", "Turn on Live Flights"]) assert.equal(chatOnlyStep(once(i)), false, i);
  assert.equal(chatOnlyStep(once("Post the result in the chat", "the Live Flights layer is ON")), false, "a page predicate in done_when");
});

test("v1012: missingReportData asks for digits when the step asks for callsign / count", () => {
  assert.notEqual(missingReportData(once(STEP4), "I looked around WSSS and posted the departures list"), "");
  assert.equal(missingReportData(once(STEP4), "2 departures: SQ321 (3200 ft, 045), TR12"), "");
  assert.equal(missingReportData(once(STEP4), "the count is zero, no departures found"), "");
  assert.equal(missingReportData(once("Summarise the findings in the mission chat", "a summary is posted in the chat"), "Everything went fine, summary posted"), "");
});

const gate = () => {
  let release!: () => void;
  const p = new Promise<void>((r) => (release = r));
  return { p, release };
};
const STEPS = [{ instruction: "switch the Live Flights layer ON", done_when: "the Live Flights layer is ON", kind: "once", way_hint: "agent" }];
const stoppedBefore = (r: ReturnType<typeof rig>) => {
  assert.equal(r.turns.length, 0, "no agent turn ran");
  assert.equal(r.blocked()?.["block_reason"], "owner_stopped", JSON.stringify(r.sent.map((s) => s.kind)));
  return String(r.blocked()?.["detail"]);
};

test("v1012: Stop while host.open is pending ends the task before step 1", async () => {
  const g = gate();
  const r = rig({ openGate: g.p, agent: async () => ({ stop_reason: "end", text: "x" }), steps: { look: async () => [] } });
  const p = r.assign(STEPS);
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "steered");
  g.release();
  await p;
  await r.runner.idle();
  assert.match(stoppedBefore(r), /before step 1/);
});

test("v1012: a bare Stop kept before the task arrives stops it at hook start", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: "x" }), steps: { look: async () => [] } });
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "kept");
  await r.assign(STEPS);
  await r.runner.idle();
  assert.match(stoppedBefore(r), /before step 1/);
});

test("v1012: stopTask while host.open is pending returns true and ends the task owner_stopped", async () => {
  const g = gate();
  const r = rig({ openGate: g.p, agent: async () => ({ stop_reason: "end", text: "x" }), steps: { look: async () => [] } });
  const p = r.assign(STEPS);
  await new Promise((res) => setTimeout(res, 30));
  assert.equal(r.mr.stopTask("t1"), true);
  g.release();
  await p;
  await r.runner.idle();
  stoppedBefore(r);
});

test("v1012: Stop cuts a skill replay at once and sends no cancelTurn", async () => {
  let skillStarted: (() => void) | undefined;
  const started = new Promise<void>((res) => (skillStarted = res));
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "should not run. Step done: yes" }),
    steps: {
      look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: OFF"'],
      runSkill: async () => {
        skillStarted?.();
        await new Promise((res) => setTimeout(res, 600));
        return { status: "done", message: "replayed", confirmed: 'switch "Live Flights: ON"' };
      },
    },
  });
  const p = r.assign([
    { instruction: "switch the Live Flights layer ON", done_when: "the Live Flights layer is ON", kind: "once", way_hint: { skill: "turn on live flights", inputs: {} } },
    { instruction: "Post the result in the chat", done_when: "a result line is posted in the chat", kind: "once", way_hint: "agent" },
  ]);
  await started;
  const t0 = Date.now();
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "steered");
  await p;
  await r.runner.idle();
  const b = r.sent.find((s) => s.kind === "task.blocked");
  assert.ok(b, "the run ends");
  assert.equal(b!.payload["block_reason"], "owner_stopped");
  assert.ok(b!.at - t0 < 300, `Stop took ${b!.at - t0} ms`);
  assert.equal(r.turns.length, 0);
  assert.equal(r.cancels.length, 0, "no cancelTurn for a replay");
});
