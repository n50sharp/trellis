// Review repro for card t_f4f692b4 (independent reviewer). Probes around R146 (chatOnlyStep / Stop timing) and R148.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { chatOnlyStep, pageStateStep, type StepPort } from "./steps.ts";
import { plainText, inputsWords, actionWords } from "./progress.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const origin = "http://127.0.0.1:42003";
const once = (instruction: string, done_when = "", goal = "") => ({ instruction, goal, done_when, kind: "once" as const });

test("REVIEW R146b: report-only steps whose words mention page state are no longer chat-only (regression probe)", () => {
  const cases: Array<[string, string]> = [
    ["Post in the chat the number of aircraft visible on the map around Changi", "the aircraft count is posted in the chat"],
    ["Report in the chat which data layers are enabled right now", "a chat line lists the enabled layers"],
    ["Write a chat line with the selected aircraft's callsign and altitude", "the callsign is posted in the chat"],
    ["Post the result in the chat and say if the details panel was open", "a result line is posted in the chat"],
    ["Summarise the findings in the mission chat: count, flight numbers, open questions", "a summary is posted in the chat"],
  ];
  const flipped = cases.filter(([i, d]) => !chatOnlyStep(once(i, d)));
  console.log("flipped to not-chat-only:", JSON.stringify(flipped.map(([i]) => `${i} :: pageState=${pageStateStep(once(i))}`), null, 1));
  // the probe records; the assertion below states what the intent needs (a pure report step stays chat-only)
  assert.equal(flipped.length, 0, `${flipped.length} of ${cases.length} report-only steps now need page confirmation`);
});

function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort }) {
  const sent: Array<{ kind: string; payload: Record<string, unknown>; at: number }> = [];
  const turns: MissionTurnRequest[] = [];
  const cancels: Array<{ s: string; at: number }> = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown>, at: Date.now() }) };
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
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async (_a, s) => void cancels.push({ s, at: Date.now() }) }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (steps_meta: unknown[]) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "God's Eye View" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps: steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta }) } as never);
  return { mr, runner, sent, turns, cancels, assign };
}

test("REVIEW R146a: a bare Stop while a skill replay runs waits for the replay to end (no cut), and still sends cancelTurn with no turn running", async () => {
  let skillStarted: (() => void) | undefined;
  const started = new Promise<void>((r) => (skillStarted = r));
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
  const blocked = r.sent.find((s) => s.kind === "task.blocked");
  console.log("ms from Stop to task.blocked:", blocked ? blocked.at - t0 : "none", "| cancelTurn calls:", r.cancels.length, "| turns:", r.turns.length);
  assert.ok(blocked, "the run ends");
  assert.equal(blocked!.payload["block_reason"], "owner_stopped");
  assert.equal(r.turns.length, 0, "no agent turn ran after Stop");
  // what the intent needs: Stop ends the run at once (as archive does); here it waits for the skill replay
  assert.ok(blocked!.at - t0 < 300, `Stop took ${blocked!.at - t0} ms: it waited for the skill replay to finish`);
});

test("REVIEW R146b end-to-end: a pure report step that mentions 'open questions' is no longer confirmed by its chat post", async () => {
  const r = rig({
    agent: async () => ({ stop_reason: "end", text: "Summary: 3 departures (SQ321, TR12, 3K685); open questions: none, the feed was live. Step done: yes" }),
    steps: { look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: ON"'] },
  });
  await r.assign([{ instruction: "Summarise the findings in the mission chat: count, flight numbers, open questions", done_when: "a summary is posted in the chat", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  const lines = r.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"]));
  const blocked = r.sent.find((s) => s.kind === "task.blocked");
  console.log("progress lines:\n  " + lines.join("\n  "), "\nblocked:", blocked?.payload["block_reason"], "| agent turns:", r.turns.length);
  assert.ok(lines.some((l) => /^Step 1 of 1 confirmed/.test(l)), "a report step is confirmed by its chat post (95cffa25 shortcut)");
  assert.equal(blocked, undefined, "the task must not end blocked");
});

test("REVIEW R148a: plainText / inputsWords edge cases that reach the chat", () => {
  console.log("nested inputs:", inputsWords({ area: { place: "Changi", radius_km: 20 }, n: 3 }));
  console.log("plainText of JSON array answer:", JSON.stringify(plainText('[{"callsign":"SQ321"},{"callsign":"TR12"}]')));
  console.log("plainText of answer with inline JSON:", JSON.stringify(plainText('Found 2: {"callsign":"SQ321","alt":1850} and more')));
  console.log("actionWords unknown tool:", actionWords("pane_list", {}));
  console.log("actionWords pane_act no kind:", actionWords("pane_act", { pane_id: "p" }));
});
