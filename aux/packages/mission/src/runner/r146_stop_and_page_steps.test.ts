// R146 (Kheira v1.0.11, effibit01, mission m-01M967THKPASYBYD3T34S525BF): (a) the owner's "Stop" in the mission chat during step 3's
// extra try was accepted, yet steps 4, 5 and 6 still ran; (b) "Step 3 of 7 confirmed (agent): the agent posted it in the chat" for
// "switch the Live Flights layer ON", while the next checks read "Live Flights layer is OFF". The step words below are the real plan's.
// Real mission runner on the real TaskRunner; a fake host, sender, agent and step port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { chatOnlyStep, pageStateStep, type StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown> };

// the Changi plan's steps, word for word from the mission's chat and end report
const STEP2 = "Move the map view to Singapore Changi Airport (WSSS): use the app's go-to-place search with 1.3500 and 103.9900, or edit the URL hash to lat=1.3500&lon=103.9900, then post a chat line saying the map is on Changi.";
const STEP3 = "In the DATA LAYERS part of the DATA LIBRARY panel, switch the Live Flights layer ON and post a chat line saying live flights are on. If the layer reports a fallback or limited state, say that in the chat line.";
const STEP4 = "Read the aircraft markers around WSSS and pick out the departures: aircraft at low altitude over the airport, climbing, with a track heading away from Changi. Exclude arrivals and overflights. Record each one's callsign or flight number, altitude and heading, and post the list plus the count in the chat. Say plainly if the count is zero.";
const STEP5 = "Select one departing aircraft on the map by its callsign so it becomes the selected/highlighted aircraft and open its details panel. Read the callsign or flight number, airline or operator, and any route, origin or destination field, and post a chat line naming the chosen aircraft. If no route or destination field exists, say so in the chat and mark the destination unverified.";
const REPORT = "Post the result in the chat: the flight number, the airline, the destination and a short summary of the track, and say plainly if no departing aircraft was found or if the feed was limited.";

const once = (instruction: string, done_when = "", goal = "") => ({ instruction, goal, done_when, kind: "once" as const });

function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const cancels: string[] = [];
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

test("R146b: the Changi steps that switch, select or open something on the page are not chat-only; the report steps still are", () => {
  assert.equal(pageStateStep(once(STEP3, "the Live Flights layer is ON")), true);
  assert.equal(chatOnlyStep(once(STEP3)), false, "layer ON: its chat line is not its proof");
  assert.equal(chatOnlyStep(once(STEP3, "a chat line says live flights are on")), false, "even when its done-when only names the chat line");
  assert.equal(chatOnlyStep(once(STEP5)), false, "selected/highlighted, details panel open");
  assert.equal(chatOnlyStep(once(STEP2)), false, "the map moved");
  // the steps whose whole job is posting in the chat keep the 95cffa25 shortcut
  assert.equal(chatOnlyStep(once(STEP4, "the list of departures and their count is posted in the chat")), true, "a reading posted in the chat");
  assert.equal(chatOnlyStep(once(REPORT, "a result line is posted in the chat")), true);
  assert.equal(chatOnlyStep(once("Report the findings to the owner in the mission chat")), true);
  assert.equal(chatOnlyStep(once("Post a chat line naming the aircraft", "the aircraft's callsign is shown in the chat")), true, "shown IN THE CHAT is not page state");
});

test("R146b: 'switch the Live Flights layer ON' is not confirmed by the agent's chat post while the page reads OFF", async () => {
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "Live flights are on: the Live Flights layer is switched ON. Step done: yes" }),
    steps: { look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: OFF"', 'heading "Welcome"'] },
  });
  await r.assign([{ instruction: STEP3, done_when: "the Live Flights layer is ON", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  const lines = r.progress();
  assert.ok(!lines.some((l) => /posted it in the chat/.test(l)), lines.join("\n"));
  assert.ok(!lines.some((l) => /^Step 1 of 1 confirmed/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /trying a different way once/.test(l)), "the extra try");
  assert.ok(lines.some((l) => /^I stopped at step 1 of 1/.test(l)), "then the owner's question");
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
});

test("R146b: the same step is confirmed when the page reads the layer ON (by the page, not by the chat post)", async () => {
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "Live flights are on. Step done: yes" }),
    steps: { look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: ON"', 'img "aircraft SQ321"'] },
  });
  await r.assign([{ instruction: STEP3, done_when: "the Live Flights layer is ON", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  const line = r.progress().find((l) => /^Step 1 of 1 confirmed/.test(l));
  assert.ok(line, r.progress().join("\n"));
  assert.doesNotMatch(line, /posted it in the chat/);
  assert.equal(r.blocked(), undefined);
});

test("R146b: a chat-only step whose agent says 'Step done: no' is not confirmed by its reply", async () => {
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "I could not read any aircraft markers: the layer is not drawn. Step done: no" }),
    steps: { look: async () => ['page "God\'s Eye View"'] },
  });
  await r.assign([{ instruction: STEP4, done_when: "the list of departures and their count is posted in the chat", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  assert.ok(!r.progress().some((l) => /posted it in the chat/.test(l)), r.progress().join("\n"));
});

test("R146a: the owner's bare Stop mid-step ends the run there: the turn is cancelled and no later step runs", async () => {
  let release: (() => void) | undefined;
  const r = rig({
    agent: async (_req, io, n) => {
      if (n === 1) return { stop_reason: "end", text: "The map is on Changi. Step done: yes" };
      await io.step({ summary: "Step 3: opening the DATA LIBRARY panel", tools: ["pane_act"] });
      // the step's turn is busy (it never comes back by itself, like the live run's extra try)
      return new Promise<MissionTurnOutcome>((res) => (release = () => res({ stop_reason: "cancelled" })));
    },
    steps: { look: async () => ['page "God\'s Eye View"', 'address "http://127.0.0.1:42003/?r=1#v=2&lat=1.3500&lon=103.9900"', 'text "Singapore Changi Airport (WSSS)"'] },
  });
  void r.assign([
    { instruction: STEP2, done_when: "the map shows Singapore Changi Airport (WSSS)", kind: "once", way_hint: "agent" },
    { instruction: STEP3, done_when: "the Live Flights layer is ON", kind: "once", way_hint: "agent" },
    { instruction: STEP4, done_when: "the list of departures and their count is posted in the chat", kind: "once", way_hint: "agent" },
    { instruction: STEP5, done_when: "the selected aircraft's details panel is open", kind: "once", way_hint: "agent" },
  ]);
  for (let i = 0; i < 100 && r.turns.length < 2; i++) await new Promise((res) => setTimeout(res, 10));
  assert.equal(r.turns.length, 2, `step 2 of 4 is running: ${r.progress().join(" | ")}`);
  const t0 = Date.now();
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "steered");
  await r.runner.idle();
  release?.();
  assert.ok(Date.now() - t0 < 2000, "ends at once, without waiting for the turn to come back");
  const lines = r.progress();
  assert.ok(lines.some((l) => /^Step 1 of 4 confirmed/.test(l)), lines.join("\n"));
  assert.ok(lines.some((l) => /^Step 2 of 4: /.test(l)));
  assert.ok(!lines.some((l) => /^Step 3 of 4/.test(l)), `no later step runs:\n${lines.join("\n")}`);
  assert.equal(r.turns.length, 2, "no further agent turn");
  assert.ok(r.cancels.length >= 1, "the agent's turn was cancelled");
  const b = r.blocked();
  assert.equal(b?.["block_reason"], "owner_stopped");
  assert.match(String(b?.["detail"]), /Stopped by the owner at step 2 of 4/);
});

test("R146a: a bare Stop before the task's turn began ends it before any step", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: "should not run" }), steps: { look: async () => [] } });
  // the run is registered when the TaskRunner hands the task to the mission hook; Stop right after that
  const p = r.assign([{ instruction: STEP3, done_when: "the Live Flights layer is ON", kind: "once", way_hint: "agent" }]);
  await r.mr.steer({ task_id: "t1", text: "stop", by: "human:owner" } as never);
  await p;
  await r.runner.idle();
  assert.ok(!r.progress().some((l) => /^Step 1 of 1 confirmed/.test(l)));
});
