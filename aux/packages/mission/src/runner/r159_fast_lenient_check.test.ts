// R159 (Cheng 7 Dec: "Whenever an action is taken, the verification take too long and usually failed"): after an action the step check is ONE
// page read under a hard cap, and a step the agent reports done ("Step done: yes") is accepted when the page does not show it failed.
// The words and pages are the two Changi runs' (docs/e2e-ryzen/2026-12-07/changi-run1-effibit01-chat.json step 3: Live Flights FALLBACK with a
// count, refused for "switched ON"; changi-run3-chat.json step 3: the map on 1.35N 103.99E, refused for the airport's name). Real mission
// runner on the real TaskRunner; a fake host, sender, agent and step port at the edge (as r158_step_try).
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";

import { APP, APP_NAME, LIVE, LIVE_PAGE_69, SEARCH, SEARCH_FULL_PAGE, SEARCH_SAID } from "../learn/r158_changi.test-util.ts";
import { createMissionRunner } from "./run.ts";
import { CHECK_CAP_MS, lenientVerdict, placesOf, positionsOf, withinCap } from "./step_check.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";

type Sent = { kind: string; payload: Record<string, unknown> };

function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort; checkSleep?: (ms: number) => Promise<void>; checkCapMs?: number }) {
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
    pauseWaitMs: 30,
    ...(o.checkSleep ? { checkSleep: o.checkSleep } : {}),
    ...(o.checkCapMs ? { checkCapMs: o.checkCapMs } : {}),
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (steps_meta: unknown[]) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin: APP, name: APP_NAME }, body: JSON.stringify({ mission_id: "mis-1", app_origin: APP, instruction: "do the steps", steps: steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta }) } as never);
  const progress = (): Sent[] => sent.filter((s) => s.kind === "task.progress");
  const lines = (): string[] => progress().map((s) => String(s.payload["text"] ?? ""));
  const tries = (): Array<Record<string, unknown>> => progress().flatMap((s) => (s.payload["step_try"] ? [s.payload["step_try"] as Record<string, unknown>] : []));
  const blocked = (): Record<string, unknown> | undefined => sent.find((s) => s.kind === "task.blocked")?.payload;
  return { mr, runner, sent, turns, assign, progress, lines, tries, blocked };
}

const SAID = "I switched the Live Flights layer: the data layers panel shows Live Flights: FALLBACK with 69 aircraft. Step done: yes";
const PAGE = ['page "God\'s Eye View"', 'heading "Data layers"', ...LIVE_PAGE_69];
const liveStep = (extra: Record<string, unknown> = {}) => ({ instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, kind: "once", way_hint: "agent", ...extra });
const say = (text: string) => async (): Promise<MissionTurnOutcome> => ({ stop_reason: "end", text });
const stepLine = (lines: string[], n: number, total: number, word: string): string | undefined => lines.find((l) => l.startsWith(`Step ${n} of ${total} ${word}`));

test("R159: Live Flights 'FALLBACK' with a count is accepted on the agent's word, in one agent turn and one page read; the chat line says lenient", async () => {
  let looks = 0;
  const r = rig({ agent: say(SAID), steps: { look: async () => (looks++, [...PAGE]) } });
  await r.assign([liveStep()]);
  await r.runner.idle();
  const line = stepLine(r.lines(), 1, 1, "confirmed");
  assert.ok(line, r.lines().join("\n"));
  assert.match(line, /^Step 1 of 1 confirmed \(agent, lenient\): /);
  assert.match(line, /Live Flights: FALLBACK/);
  assert.match(line, /69 aircraft/);
  assert.equal(r.turns.length, 1, "no second agent turn to verify");
  assert.equal(looks, 1, "one page read for the check");
  assert.equal(r.blocked(), undefined);
  assert.ok(!r.lines().some((l) => /trying a different way once|I stopped at step/.test(l)), r.lines().join("\n"));
  // the journal hears it as accepted on the agent's word (doubt), with the page lines: the next plan words the done-when the way the app shows it
  assert.deepEqual(r.tries().map((t) => t["outcome"]), ["doubt"]);
  assert.ok((r.tries()[0]!["page"] as string[]).includes('switch "Live Flights: FALLBACK"'));
});

test("R159: every step accepted on the agent's word says so in its chat line", async () => {
  const r = rig({ agent: say(SAID), steps: { look: async () => [...PAGE] } });
  await r.assign([liveStep(), liveStep({ instruction: "Turn the live flights layer on again.", goal: "again" })]);
  await r.runner.idle();
  assert.ok(stepLine(r.lines(), 1, 2, "confirmed (agent, lenient)"), r.lines().join("\n"));
  assert.ok(stepLine(r.lines(), 2, 2, "confirmed (agent, lenient)"), r.lines().join("\n"));
});

test("R159: the agent saying 'Step done: no' is never accepted, whatever the page shows", async () => {
  const r = rig({ agent: say(SAID.replace("Step done: yes", "Step done: no")), steps: { look: async () => [...PAGE] } });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.ok(!stepLine(r.lines(), 1, 1, "confirmed"), r.lines().join("\n"));
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
});

test("R159: an explicit OFF is refused (extra try, then the owner's question, R155)", async () => {
  const r = rig({ agent: say(SAID), steps: { look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: OFF"', 'heading "Welcome"'] } });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.ok(!stepLine(r.lines(), 1, 1, "confirmed"), r.lines().join("\n"));
  assert.ok(r.lines().some((l) => /trying a different way once/.test(l)));
  assert.ok(r.lines().some((l) => /^I stopped at step 1 of 1/.test(l)), "the owner's question still appears");
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
  assert.equal(r.turns.length, 2, "one try and the one extra try: no more");
});

test("R159: error text on the page is refused, even with a FALLBACK row and a count", async () => {
  const r = rig({ agent: say(SAID), steps: { look: async () => [...PAGE, 'alert "Error: could not load the live feed"'] } });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.ok(!stepLine(r.lines(), 1, 1, "confirmed"), r.lines().join("\n"));
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
});

// v1.0.14 owner rule: "Fallback is still working not no live feed": FALLBACK is a working ON state, with or without a count
test("R159: FALLBACK with no aircraft count anywhere is accepted (owner rule: Fallback is still working)", async () => {
  const r = rig({ agent: say(SAID), steps: { look: async () => ['page "God\'s Eye View"', 'switch "Live Flights: FALLBACK"'] } });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.ok(stepLine(r.lines(), 1, 1, "confirmed"), r.lines().join("\n"));
});

const SHOW_STEP = {
  instruction: "Show Singapore Changi Airport on the map with the app's own command.",
  goal: "Singapore Changi Airport is in view on the map",
  done_when: "The map view is centred on Singapore Changi Airport",
  kind: "once",
  way_hint: { skill: "Show on map", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99" } },
};
const ZOOM_STEP = {
  instruction: "Zoom the map to Singapore Changi Airport.",
  goal: "the map is zoomed to Singapore Changi Airport",
  done_when: "The map shows Singapore Changi Airport",
  kind: "once",
  way_hint: "agent",
};
const AT_CHANGI = ['page "God\'s Eye View"', 'address "http://127.0.0.1:42003/#lat=1.3500&lon=103.9900"', 'text "1.35N 103.99E"', 'text "Serangoon, Singapore"'];
const AT_TOKYO = ['page "God\'s Eye View"', 'address "http://127.0.0.1:42003/#lat=35.5500&lon=139.7800"', 'text "35.55N 139.78E"'];

test("R159: a map at the place's coordinates is accepted for 'zoom to Changi' (the coordinates the plan's own step carries)", async () => {
  let looks = 0;
  const r = rig({
    agent: say("I zoomed the map to the airport. Step done: yes"),
    steps: { runSkill: async () => ({ status: "done", message: "ok", confirmed: "the map is on Changi" }), look: async () => (looks++, [...AT_CHANGI]) },
  });
  await r.assign([SHOW_STEP, ZOOM_STEP]);
  await r.runner.idle();
  assert.ok(stepLine(r.lines(), 1, 2, "confirmed (skill)"), r.lines().join("\n"));
  const line = stepLine(r.lines(), 2, 2, "confirmed");
  assert.ok(line, r.lines().join("\n"));
  assert.match(line, /^Step 2 of 2 confirmed \(agent, lenient\): the map is at 1\.35, 103\.99, which is Singapore Changi Airport/);
  assert.equal(r.turns.length, 1, "only the zoom step took an agent turn");
  assert.equal(looks, 2, "one page read per step's check");
  assert.equal(r.blocked(), undefined);
});

test("R159: a map at another place than the one named is refused for 'zoom to Changi'", async () => {
  const r = rig({
    agent: say("I zoomed the map to the airport. Step done: yes"),
    steps: { runSkill: async () => ({ status: "done", message: "ok", confirmed: "the map is on Changi" }), look: async () => [...AT_TOKYO] },
  });
  await r.assign([SHOW_STEP, ZOOM_STEP]);
  await r.runner.idle();
  assert.ok(!stepLine(r.lines(), 2, 2, "confirmed"), r.lines().join("\n"));
  assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
});

test("R159: changi run 3 step 3: the map on 1.35N 103.99E and 'Step done: yes' is accepted although the page never writes the airport's name", async () => {
  let looks = 0;
  const r = rig({ agent: say(SEARCH_SAID), steps: { look: async () => (looks++, [...SEARCH_FULL_PAGE]) } });
  await r.assign([{ instruction: SEARCH.instruction, goal: SEARCH.goal, done_when: SEARCH.done_when, kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  const line = stepLine(r.lines(), 1, 1, "confirmed");
  assert.ok(line, r.lines().join("\n"));
  // R177: Changi's coordinates are known from the step's words now, so the evidence names the place (was: "the map shows a position")
  assert.match(line, /confirmed \(agent, lenient\): the map is at 1\.35, 103\.99, which is Singapore Changi Airport/);
  assert.equal(r.turns.length, 1);
  assert.equal(looks, 1);
});

test("R159: report-only steps keep R146: the chat answer must carry the data, and the page never stands in for it", async () => {
  const REPORT = "Read the aircraft markers around WSSS, record each one's callsign or flight number and post the list plus the count in the chat.";
  const r = rig({ agent: say("I looked and posted the list in the chat. Step done: yes"), steps: { look: async () => [...AT_CHANGI] } });
  await r.assign([{ instruction: REPORT, goal: "", done_when: "the list of departures and their count is posted in the chat", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  assert.ok(!stepLine(r.lines(), 1, 1, "confirmed"), r.lines().join("\n"));
});

test("R159: a page read that never comes back ends at the cap (fake clock): the agent's word stands, one read, nothing waits longer", async () => {
  let t = 0;
  let looks = 0;
  const r = rig({
    agent: say(SAID),
    checkSleep: async (ms) => {
      await new Promise((res) => setImmediate(res)); // a macrotask: a read that answers in microtasks always wins
      t += ms;
    },
    steps: { look: () => (looks++, new Promise<string[]>(() => undefined)) },
  });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.equal(looks, 1, "one page read");
  assert.equal(t, CHECK_CAP_MS, "the check took exactly the cap, no more");
  assert.ok(CHECK_CAP_MS <= 5000, "a few seconds at most");
  const line = stepLine(r.lines(), 1, 1, "confirmed");
  assert.ok(line, r.lines().join("\n"));
  assert.match(line, /confirmed \(agent, lenient\): the page could not be read in time/);
  assert.equal(r.turns.length, 1, "no second agent turn");
});

test("R159: an unread page and no agent 'Step done: yes' is refused after the one capped read per try; the owner's question follows", async () => {
  let t = 0;
  let looks = 0;
  const r = rig({
    agent: say("I tried. Step done: no"),
    checkSleep: async (ms) => {
      await new Promise((res) => setImmediate(res));
      t += ms;
    },
    steps: { look: () => (looks++, new Promise<string[]>(() => undefined)) },
  });
  await r.assign([liveStep()]);
  await r.runner.idle();
  assert.equal(looks, 2, "one read for the try and one for the single extra try");
  assert.equal(t, 2 * CHECK_CAP_MS);
  assert.ok(r.lines().some((l) => /^I stopped at step 1 of 1/.test(l)), r.lines().join("\n"));
});

test("R159: a slow read is cut at the cap in real time too (20 ms cap, a read that takes 2 s)", async () => {
  const r = rig({ agent: say(SAID), checkCapMs: 20, steps: { look: () => new Promise<string[]>((res) => setTimeout(() => res([...PAGE]), 2000).unref()) } });
  const t0 = Date.now();
  await r.assign([liveStep()]);
  await r.runner.idle();
  const took = Date.now() - t0;
  assert.ok(took < 1500, `the check waited ${took} ms for a 20 ms cap`);
  assert.ok(stepLine(r.lines(), 1, 1, "confirmed (agent, lenient)"), r.lines().join("\n"));
});

test("R159 step_check: state synonyms are on (on / active / enabled / FALLBACK + count); an explicit OFF is a failure", () => {
  const step = { instruction: "Turn the live flights layer on.", goal: "Live flights show", done_when: "The Live Flights layer is switched ON and an aircraft count is shown." };
  const said = "Done. Step done: yes";
  const v = (page: string[], o: { said?: string; readable?: boolean } = {}) => lenientVerdict({ step, page, said: o.said ?? said, readable: o.readable ?? true });
  for (const row of ['switch "Live Flights: ON"', 'switch "Live Flights" [on]', 'switch "Live Flights: ACTIVE"', 'switch "Live Flights: Enabled"', 'switch "Live Flights: LIVE"']) {
    assert.equal(v([row]).accept, true, row);
  }
  assert.equal(v(['switch "Live Flights: FALLBACK"', 'text "76 aircraft"']).accept, true);
  assert.equal(v(['switch "Live Flights: FALLBACK"']).accept, true, "FALLBACK with no count is still working (owner rule)");
  assert.equal(v(['switch "Live Flights: FALLBACK"']).failure, undefined, "...and not a failure");
  for (const row of ['switch "Live Flights: OFF"', 'switch "Live Flights" [off]', 'checkbox "Live Flights: disabled"']) {
    const r = v([row, 'text "76 aircraft"']);
    assert.equal(r.accept, false, row);
    assert.match(r.failure ?? "", /explicit OFF/, row);
  }
  // an action label is not a state: the button that turns the layer off says the layer is on
  assert.equal(v(['button "Turn Live Flights off"', 'switch "Live Flights: ON"']).accept, true);
  // needs the agent's own yes
  assert.equal(v(['switch "Live Flights: ON"'], { said: "Done." }).accept, false);
  assert.equal(v(['switch "Live Flights: ON"'], { said: "Not done. Step done: no" }).accept, false);
  // an unread page never refuses on its own
  assert.equal(v([], { readable: false }).accept, true);
  assert.equal(v([], { readable: false, said: "Step done: no" }).accept, false);
  // a turn-it-off step reads the other way round
  const off = lenientVerdict({ step: { instruction: "Turn the Weather layer off.", goal: "Weather hidden", done_when: "The Weather layer is OFF" }, page: ['switch "Weather: OFF"'], said, readable: true });
  assert.equal(off.accept, true);
  assert.match(lenientVerdict({ step: { instruction: "Turn the Weather layer off.", goal: "Weather hidden", done_when: "The Weather layer is OFF" }, page: ['switch "Weather: ON"'], said, readable: true }).failure ?? "", /still ON/);
});

test("R159 step_check: places from the plan's command inputs, positions read from the page, and the near / far rule", () => {
  assert.deepEqual(placesOf([{ way_hint: { skill: "x", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30" } } }, {}]), [{ name: "Singapore Changi Airport", lat: 1.35, lon: 103.99 }]);
  assert.deepEqual(placesOf([{ way_hint: { skill: "x", inputs: { "area.lat": "1.35", "area.lon": "103.99" } } }]), [], "no name, no place");
  assert.deepEqual(positionsOf(['address "http://x/#lat=1.3500&lon=103.9900"', 'text "35.55N 139.78E"', 'status "lat 1.36, lon 103.99"', 'text "12 aircraft"']), [
    { lat: 1.35, lon: 103.99 },
    { lat: 35.55, lon: 139.78 },
    { lat: 1.36, lon: 103.99 },
  ]);
  const step = { instruction: "Zoom the map to Singapore Changi Airport.", goal: "zoomed", done_when: "The map shows Singapore Changi Airport" };
  const places = [{ name: "Singapore Changi Airport", lat: 1.35, lon: 103.99 }];
  const said = "Step done: yes";
  assert.equal(lenientVerdict({ step, page: ['text "1.35N 103.99E"'], said, readable: true, places }).accept, true);
  assert.equal(lenientVerdict({ step, page: ['text "1.70N 104.50E"'], said, readable: true, places }).accept, false, "between near and far: neither");
  assert.equal(lenientVerdict({ step, page: ['text "1.70N 104.50E"'], said, readable: true, places }).failure, undefined);
  assert.match(lenientVerdict({ step, page: ['text "35.55N 139.78E"'], said, readable: true, places }).failure ?? "", /another place/);
});

test("R159 step_check: withinCap gives the work when it is in time, LATE when not, and drops a late error", async () => {
  assert.equal(await withinCap(Promise.resolve(7), 1000), 7);
  const late = await withinCap(new Promise<number>((_ok, fail) => setTimeout(() => fail(new Error("late")), 60).unref()), 10);
  assert.notEqual(typeof late, "number");
  await new Promise((res) => setTimeout(res, 100)); // the late rejection must not surface as an unhandled one
});
