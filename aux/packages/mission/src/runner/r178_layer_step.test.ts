// R178: the Changi run on Ryzen v1.0.17, 8 Dec 05:21 (docs/e2e-ryzen/2026-12-08/M1-chat-v117-run1.txt, mission m-01M9964DHRTMYF9JDVVPTCYV5H).
// Step 3 "Turn the live aircraft layer on so aircraft flying around Changi show on the map" (planner done-when "live aircraft are showing on
// the map around the airport.") was refused three times: "I tried working on the page myself but cannot confirm that live aircraft are showing
// on the map around the airport.. The page shows: button "Back to live at the starting view"; button "Live Flights: ON"; button "Live Vessels:
// OFF"" (then "Live Flights: FALLBACK"). Each answer ended "Step done: yes" and none said it could not (Ryzen node.db events): the check could
// not tie "live aircraft" to the row "Live Flights" (only "live" was shared, and "Changi" is where, not what). Owner rule: FALLBACK is working.
// The step words, the agent's three answers and the page lines below are the run's own (planner journal entries 35-37, node.db chunks).
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";

import { createMissionRunner } from "./run.ts";
import { evidencePage, layerStateShown, lenientVerdict, saidNotDone } from "./step_check.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

const APP = "http://127.0.0.1:42003";

const STEP3 = {
  instruction: "Turn the live aircraft layer on so aircraft flying around Changi show on the map.",
  goal: "Turn the live aircraft layer on so aircraft flying around Changi show on the map.",
  done_when: "live aircraft are showing on the map around the airport.",
};

const SAID_1 =
  "overlord: The live aircraft layer is now on, with about 11,600 aircraft being fed in and updated just now — so planes around Changi should be showing on the map.\n\n" +
  "What I did:\n- None of the app's learned commands fit \"turn a layer on\", so I did this on the page itself: one click on the Live Flights button in the data layer list.\n" +
  "- The page confirmed it: that row now reads ON, with a count of 11.6K aircraft from the OpenSky feed, timestamped this minute.\n\nNothing needed from you.\n\nStep done: yes";
const SAID_2 =
  "overlord: The live aircraft layer is on and working — the page now labels the view itself as \"LIVE FLIGHTS\", with aircraft being fed in from the backup flight source.\n\n" +
  "This time it was a different, hands-off check rather than another click:\n- I only read the page, no clicks and no reload.\n" +
  "- It shows the aircraft layer on, but the main flight source has just dropped and it has switched to the backup one (a regional feed covering 250 nautical miles) — the aircraft are still flowing, so it's working data, not a failure.\n" +
  "- The view header confirms the \"live flights\" label was added, and the camera is still over Changi at about 30 km height.\n\n" +
  "I'm deliberately not switching the layer off and on again; that backup state is the healthy one while the main source is throttled. I noted the source change for the mission once.\n\nNothing needed from you.\n\nStep done: yes";
const SAID_3 =
  "overlord: The aircraft layer is on and live — the page now counts 21 aircraft in the feed, timestamped 26 seconds ago.\n\n" +
  "What I checked this time (no clicks, nothing switched):\n- I re-ran the app's \"aircraft around an area\" read command, but it didn't answer in time, so I didn't wait on it or retry.\n" +
  "- The page read tells the story by itself: the Live Flights row is still in its backup mode from the regional feed, the count has changed to 21 aircraft and the timestamp is ticking forward — so it's live data, not a frozen panel.\n" +
  "- The view is still over Changi, and the flight data attribution line still credits the aircraft feed.\n\nNothing needed from you.\n\nStep done: yes";

const HUD = 'text "NORMAL METRO SECTOR 1.35N 104.00E | NORTHERN OCEANIC GRID | ALT 29.9KM | WINDOW 34X20KM | SUN -24° | ONA 0° | UTC+7"';
const LOCATION = 'clickable "LOCATION + 📍 Singapore Changi Airport (SIN) Changi, Singapore Austin San Franci"';
/** What the step check read on the first refusal (journal entry 35) and on the second and third (36, 37). */
const PAGE_ON = ['page "God\'s Eye View"', HUD, LOCATION, 'button "Back to live at the starting view"', 'button "Live Flights: ON"', 'button "Live Vessels: OFF"'];
const PAGE_FALLBACK = ['page "God\'s Eye View"', `text "FALLBACK | ${HUD.slice(6)}`, LOCATION, 'button "Back to live at the starting view"', 'button "Live Flights: FALLBACK"', 'button "Live Vessels: OFF"'];

test("R178: the agent's three step-3 answers are not 'could not' ('should be showing', 'the main flight source has just dropped', 'didn't answer in time')", () => {
  for (const said of [SAID_1, SAID_2, SAID_3]) {
    assert.equal(saidNotDone(said), false, said.slice(0, 80));
    assert.equal(saidNotDone(said.replace(/\n\nStep done: yes$/, "")), false, `without its Step done line: ${said.slice(0, 80)}`);
  }
  // R175 kept: an answer that says it could not is still not done
  assert.equal(saidNotDone("I could not turn the live aircraft layer on: the Live Flights button did nothing.\n\nStep done: yes"), true);
});

test("R178: the layer's own row ('Live Flights: ON' / 'FALLBACK') confirms 'live aircraft are showing on the map'; 'Live Vessels: OFF' is another layer", () => {
  for (const [page, said, state] of [
    [PAGE_ON, SAID_1, "ON"],
    [PAGE_FALLBACK, SAID_2, "FALLBACK"],
    [PAGE_FALLBACK, SAID_3, "FALLBACK"],
  ] as const) {
    const v = lenientVerdict({ step: STEP3, page: [...page], said, readable: true });
    assert.equal(v.accept, true, `${state}: ${JSON.stringify(v)}`);
    assert.match(v.evidence, new RegExp(`Live Flights: ${state}`));
    assert.ok(!/Live Vessels/.test(v.evidence), v.evidence);
    assert.match(layerStateShown(STEP3, page), new RegExp(`button "Live Flights: ${state}"`));
  }
  // R175's subject filter never drops the layer's state control on a layer step
  assert.ok(evidencePage(STEP3.done_when, PAGE_ON).includes('button "Live Flights: ON"'));
  // with or without a count, the dotted form too
  for (const row of ['button "Live Flights: 11.6K · ON · OpenSky Network · just now"', 'button "Live Flights · 11.6K · ON · OpenSky Network"', 'button "Live Flights: 14.4K — STALE · OpenSky Network"', 'switch "Live Flights" [on]']) {
    const page = ['page "God\'s Eye View"', HUD, row, 'button "Live Vessels: OFF"'];
    assert.ok(evidencePage(STEP3.done_when, page).includes(row), row);
    assert.notEqual(layerStateShown(STEP3, page), "", row);
    assert.equal(lenientVerdict({ step: STEP3, page, said: SAID_1, readable: true }).accept, true, row);
  }
  // other words for the same layer: planes, flights
  assert.notEqual(layerStateShown({ instruction: "Switch the planes layer on.", goal: "", done_when: "Planes are drawn on the map." }, PAGE_ON), "");
  // the aircraft layer OFF (another layer ON) is refused: never the vessels row for an aircraft step
  const off = ['page "God\'s Eye View"', HUD, 'button "Live Flights: OFF"', 'button "Live Vessels: ON"'];
  assert.equal(layerStateShown(STEP3, off), "");
  const refused = lenientVerdict({ step: STEP3, page: off, said: SAID_1, readable: true });
  assert.equal(refused.accept, false, JSON.stringify(refused));
  assert.match(refused.failure ?? "", /explicit OFF: button "Live Flights: OFF"/);
  // no aircraft layer row at all: nothing to confirm by
  assert.equal(layerStateShown(STEP3, ['page "God\'s Eye View"', HUD, 'button "Live Vessels: ON"']), "");
});

// ---- a real mission runner on the real TaskRunner, fake host / agent / page port at the edge (as r175_r177_step_check)

type Sent = { kind: string; payload: Record<string, unknown> };
function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort }) {
  const sent: Sent[] = [];
  const turns: MissionTurnRequest[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req, io) => (turns.push(req), o.agent(req, io, turns.length)) };
  const mr = createMissionRunner({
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
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (meta: unknown[]) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin: APP, name: "God's Eye View" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: APP, instruction: "do the steps", steps: meta.map((s) => (s as { instruction: string }).instruction), steps_meta: meta }) } as never);
  const lines = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return { runner, turns, assign, lines };
}
const once = (s: object) => ({ ...s, kind: "once", way_hint: "agent" });

test("R178: the runner confirms step 3 on its first try when the page reads 'Live Flights: ON' (run: refused 3 times, owner asked twice)", async () => {
  const r = rig({
    agent: async (_req, io) => {
      await io.step({ summary: "Turn Live Flights layer on", action: "clicked e43", outcome: "ok: Turn Live Flights layer on (result ok)", ok: true });
      return { stop_reason: "end", text: SAID_1 };
    },
    steps: { look: async () => [...PAGE_ON] },
  });
  await r.assign([once(STEP3)]);
  await r.runner.idle();
  const all = r.lines().join("\n");
  assert.ok(r.lines().some((l) => /^Step 1 of 1 confirmed \(agent\): the layer reads so: button "Live Flights: ON"/.test(l)), all);
  assert.ok(!/not confirmed yet|I stopped at step/.test(all), all);
  assert.equal(r.turns.length, 1);
});

test("R178: 'Live Flights: FALLBACK' confirms it too, even with no 'Step done' line (owner rule: Fallback is still working)", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: SAID_2.replace(/\n\nStep done: yes$/, "") }), steps: { look: async () => [...PAGE_FALLBACK] } });
  await r.assign([once(STEP3)]);
  await r.runner.idle();
  const all = r.lines().join("\n");
  assert.ok(r.lines().some((l) => /^Step 1 of 1 confirmed \(agent\): the layer reads so: button "Live Flights: FALLBACK"/.test(l)), all);
  assert.ok(!/I stopped at step/.test(all), all);
});

test("R178 keeps R175: an agent that says it could not turn the layer on is never confirmed by the row", async () => {
  const r = rig({ agent: async () => ({ stop_reason: "end", text: "I could not turn the live aircraft layer on: the button did nothing.\n\nStep done: no" }), steps: { look: async () => [...PAGE_ON] } });
  await r.assign([once(STEP3)]);
  await r.runner.idle();
  const all = r.lines().join("\n");
  assert.ok(!r.lines().some((l) => /^Step 1 of 1 confirmed/.test(l)), all);
  assert.ok(r.lines().some((l) => /^I stopped at step 1 of 1/.test(l)), all);
});
