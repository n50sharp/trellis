// Reviewer repros for card t_f4f692b4 (R145/R146/R148). Not part of the change.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { chatOnlyStep } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";
import type { StepPort } from "./steps.ts";

const origin = "http://127.0.0.1:42003";
type Sent = { kind: string; payload: Record<string, unknown> };
const once = (instruction: string, done_when = "", goal = "") => ({ instruction, goal, done_when, kind: "once" as const });

function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort; open?: () => Promise<{ pane_id: string }> }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const cancels: string[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: o.open ?? (async () => ({ pane_id: "pane-1" })), close: async () => undefined, closeMission: async () => [] },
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

// F-REPORT: pure report steps that merely MENTION a page word are no longer chat-only
test("REVIEW: report-only steps that mention a page word stay chat-only", () => {
  const cases = [
    once("Post the selected aircraft's flight number, altitude and heading in the chat", "the flight number is posted in the chat"),
    once("Report in the chat whether the Live Flights layer is ON or OFF", "a chat line says the layer state"),
    once("Post in the chat the list of aircraft visible around Changi", "the list is posted in the chat"),
    once("Summarize the opened details panel in the chat", "a summary is posted in the chat"),
  ];
  const got = cases.map((c) => chatOnlyStep(c));
  assert.deepEqual(got, [true, true, true, true], `chatOnlyStep per case: ${JSON.stringify(got)}`);
});

test("REVIEW: a report step 'Post the selected aircraft's flight number in the chat' is confirmed by the agent's chat answer", async () => {
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "SQ321 Singapore Airlines, altitude 3200 ft, heading 045. Step done: yes" }),
    steps: { look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: ON"'] },
  });
  await r.assign([{ instruction: "Post the selected aircraft's flight number, altitude and heading in the chat", done_when: "the flight number is posted in the chat", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  const lines = r.progress();
  assert.ok(lines.some((l) => /^Step 1 of 1 confirmed/.test(l)), lines.join("\n"));
  assert.equal(r.blocked(), undefined, `blocked: ${JSON.stringify(r.blocked())}\n${lines.join("\n")}`);
});

// F-STEP4: the real step 4 ("pick out the departures ... post the list") is still confirmed by a chat post that names no aircraft
const STEP4 = "Read the aircraft markers around WSSS and pick out the departures: aircraft at low altitude over the airport, climbing, with a track heading away from Changi. Exclude arrivals and overflights. Record each one's callsign or flight number, altitude and heading, and post the list plus the count in the chat. Say plainly if the count is zero.";
test("REVIEW: R146b step 4 is confirmed by a chat post naming no aircraft while the page shows Live Flights OFF", async () => {
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "I looked around WSSS and posted the departures list in the chat for the owner. Step done: yes" }),
    steps: { look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: OFF"', 'heading "Welcome"'] },
  });
  await r.assign([{ instruction: STEP4, done_when: "the list of departures and their count is posted in the chat", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  const lines = r.progress();
  assert.ok(!lines.some((l) => /posted it in the chat/.test(l)), `confirmed with no aircraft named:\n${lines.join("\n")}`);
});

// F-CLAIMED-WINDOW: R145 now lets the chat send Stop to a CLAIMED task. While the machine is still opening the app (task claimed,
// no run registered yet: run.ts registers the run only after host.open / the run approval), the Stop is kept as a note and every
// step then runs anyway.
test("REVIEW: a bare Stop sent while the claimed task is still opening its app does not stop the run", async () => {
  let release: (() => void) | undefined;
  const r = rig({
    open: () => new Promise((res) => (release = () => res({ pane_id: "pane-1" }))),
    agent: async () => ({ stop_reason: "end", text: "The map is on Changi. Step done: yes" }),
    steps: { look: async () => ['page "God\'s Eye View"', 'text "Singapore Changi Airport (WSSS)"'] },
  });
  const p = r.assign([
    { instruction: "Move the map view to Singapore Changi Airport (WSSS)", done_when: "the map shows Singapore Changi Airport (WSSS)", kind: "once", way_hint: "agent" },
    { instruction: "Move the map view to Singapore Changi Airport (WSSS) again", done_when: "the map shows Singapore Changi Airport (WSSS)", kind: "once", way_hint: "agent" },
  ]);
  for (let i = 0; i < 100 && !release; i++) await new Promise((res) => setTimeout(res, 10));
  const said = await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never);
  release?.();
  await p;
  await r.runner.idle();
  const lines = r.progress();
  console.log(`steer returned: ${said}; turns run after Stop: ${r.turns.length}; blocked: ${JSON.stringify(r.blocked() ?? null)}\n${lines.join("\n")}`);
  assert.equal(r.turns.length, 0, "no step runs after the owner's Stop");
});
