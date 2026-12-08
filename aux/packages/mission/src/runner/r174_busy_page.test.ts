// R174 (Changi run 3, 8 Dec): step 2 "turn on Live Flights" took 9 min 20 s: the agent added its own waits ("Give the feed time to connect",
// "Let the flight feed settle"), retried findings that timed out, and the chat line of a malformed call read only
// 'did x on the page -> failed: Validation failed for tool "pane_act":'. God's Eye View's layer row is a button ("Live Flights: ON").
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { actionWords, outcomeWords } from "./progress.ts";
import { FINDING_RULE, LAYER_ON_RULE, NO_SETTLE_WAIT_RULE, lenientVerdict } from "./step_check.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest } from "./types.ts";

const APP = "http://127.0.0.1:42003";

function rig(look: () => string[], agentText: string) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: agentText } as MissionTurnOutcome) };
  const steps: StepPort = { look: async () => look() };
  const mr = createMissionRunner({ stepPauseMs: 0, host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] }, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender, steps, pauseWaitMs: 30 });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (meta: unknown[]) => runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin: APP, name: "God's Eye View" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: APP, instruction: "do the steps", steps: meta.map((s) => (s as { instruction: string }).instruction), steps_meta: meta }) } as never);
  const lines = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return { runner, assign, turns, lines };
}

const LAYER_STEP = { instruction: "Turn on the live aircraft layer so planes flying around Changi show on the map", goal: "Live Flights is on", done_when: "The Live Flights layer reads ON", kind: "once", way_hint: "agent" };

test("R174: the step prompt says a layer reading ON/FALLBACK/STALE with a count is done at once, no settle waits, and a finding never holds the step", async () => {
  const r = rig(() => ['button "Live Flights: ON"'], "Live Flights is on. Step done: yes");
  await r.assign([LAYER_STEP]);
  await r.runner.idle();
  const p = r.turns[0]!.text ?? "";
  for (const rule of [LAYER_ON_RULE, NO_SETTLE_WAIT_RULE, FINDING_RULE]) assert.ok(p.includes(rule), rule);
  assert.match(LAYER_ON_RULE, /at once/);
  assert.match(NO_SETTLE_WAIT_RULE, /settle|connect/);
  assert.match(FINDING_RULE, /never .*again|do not .*again/i);
});

test("R174: God's Eye View's layer row is a button named 'Live Flights: ON': the lenient check reads it as the layer's state", () => {
  const v = (page: string[]) => lenientVerdict({ step: LAYER_STEP, page, said: "Step done: yes", readable: true });
  const on = v(['button "Clear selected data layers"', 'button "Live Flights: ON"', 'button "Military Flights: OFF"']);
  assert.equal(on.accept, true, JSON.stringify(on));
  assert.match(on.evidence, /Live Flights: ON/);
  assert.equal(v(['button "Live Flights: 11.6K · FALLBACK · adsb.lol"']).accept, true);
  assert.equal(v(['button "Live Flights: OFF"']).accept, false, "an explicit OFF refuses");
  assert.equal(v(['button "Turn Live Flights off"']).accept, false, "an action's label is no state");
});

test("R174: the chat line of a malformed call says what was wrong, not only 'Validation failed'", () => {
  const said = 'Validation failed for tool "pane_act":\n  - kind: expected one of ["click","type","key","scroll","navigate","select","wait","screenshot","batch","read"]\n\nReceived arguments:\n{\n  "pane_id": "RW_GUARD",\n  "kind": "x"\n}';
  const out = outcomeWords("pane_act", false, said);
  assert.match(out, /kind: expected one of/);
  assert.doesNotMatch(out, /^failed: Validation failed for tool "pane_act":$/);
  assert.equal(actionWords("pane_act", { pane_id: "RW_GUARD", kind: "x" }), 'called pane_act with kind "x", which it does not have');
  assert.equal(actionWords("pane_act", { pane_id: "p-1", kind: "snapshot" }), "read the page");
});
