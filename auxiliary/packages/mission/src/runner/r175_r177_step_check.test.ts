// The Changi run on Ryzen, 8 Dec 03:37 (docs/e2e-ryzen/2026-12-08/M1-chat-v116-run1.txt, mission m-01M9905S6FE92DVF35H7SH8379).
// step 4's agent answered "I couldn't select an aircraft on the map ... I can't confirm a click landed on one", yet the step was
// "confirmed (agent): button \"Clear selected data layers\"; button \"Open AI chat\"; button \"list aircraft departing Changi airport now ...\""
// (unrelated buttons, the last one an echo of what the agent itself had typed), and step 5 then watched "that same aircraft" with nothing chosen.
// step 2 typed "Singapore Changi Airport" + Enter and the map moved to 1.35N 104.00E, but the check refused it: its page read listed only
// named elements, never the map's position readout (page text), and the plan carried no coordinates for Changi.
// The page lines, the agent's words and the plan's step words below are the run's own (Ryzen node.db events and the planner journal).
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";

import { createMissionRunner } from "./run.ts";
import { evidencePage, lenientVerdict, nothingChosen, placeEvidence, positionsOf, saidNotDone } from "./step_check.ts";
import { readoutLines } from "./positions.ts";
import { knownPlaceIn } from "./known_places.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest, TurnIO } from "./types.ts";
import { LearnService } from "../learn/index.ts";
import { MemStore } from "../learn/fixture.test-util.ts";
import { LIVE, SEARCH } from "../learn/r158_changi.test-util.ts";
import type { LearnPanePort, PaneView } from "../learn/types.ts";
import { readsEarlierAnswer } from "../plan/command_step.ts";

const APP = "http://127.0.0.1:42003";

// ---- the run's own words and pages

const STEP2 = { instruction: "Put Singapore Changi Airport in view on the map.", goal: "Put Singapore Changi Airport in view on the map.", done_when: "The map view is centred on the Changi airport area." };
const STEP3 = { instruction: "Turn the live flights layer on so aircraft flying around Changi appear on the map.", goal: "Turn the live flights layer on so aircraft flying around Changi appear on the map.", done_when: "The live aircraft layer is on and its layer row shows a flight count." };
const STEP4 = {
  instruction: "Watch the map, pick any aircraft that is leaving Changi, select it so its details are shown, and tell the chat its flight number or callsign, its airline and where it is heading.",
  goal: "Watch the map, pick any aircraft that is leaving Changi, select it so its details are shown, and tell the chat its flight number or callsign, its airline and where it is heading.",
  done_when: "One aircraft leaving Changi is selected on the map with its details shown, and the chat names its flight, airline and destination.",
};
const STEP5 = {
  instruction: "Follow that same aircraft for ten minutes: every 30 seconds read its position and track again, and post a short chat line with its callsign, altitude, heading and how far it has moved from Changi.",
  goal: "Follow that same aircraft for ten minutes: every 30 seconds read its position and track again, and post a short chat line with its callsign, altitude, heading and how far it has moved from Changi.",
  done_when: "The map keeps showing the same aircraft and each check posts a chat line about it.",
};

const STEP4_SAID =
  "overlord: I couldn't select an aircraft on the map — the plane markers and the details pop-up are painted onto the map itself, so the page gives no readable text for them and I can't confirm a click landed on one. " +
  "What I actually checked: the app's own aircraft commands can't be run in this session; its built-in chat is down (\"the provider rejected the API key\"); I clicked where a just-departed SIA flight should be.";
/** What step 4's check read (the planner journal's page lines and the chat line's evidence). */
const STEP4_PAGE = [
  'page "God\'s Eye View"',
  'address "http://127.0.0.1:42003/#v=2&lat=1.3644&lon=103.9915&alt=25000&heading=360&pitch=-90&roll=0"',
  'button "Clear selected data layers"',
  'button "Open AI chat"',
  'button "list aircraft departing Changi airport now with callsign, airline and destinatio"',
  'button "Reset map to north up. Current heading 0 degrees"',
  'button "Live Flights: ON"',
  'combobox "Search places, layers and things on the map, or ask GEV"',
];
/** The agent's action line for the GEV question it typed (progress.ts actionWords clips the text at 60 characters). */
const STEP4_TYPED_ACTION = 'clicked e69, then typed "list aircraft departing Changi airport now with callsign, a…" into e69 and submitted';

const STEP3_SAID =
  "overlord: Live flights is on — the layer row now reads 11.6K aircraft and the feed shows as live, just updated. No learned command was available to run in the app (the listed ones could not be called here), so I did it by hand: opened the data layers panel and switched Live Flights from off to on.\n\nStep done: yes";
const STEP2_SAID_1 =
  "overlord: Changi airport is now in view — the map's readout moved from a whole-globe view over North America to 1.35°N 104.00°E at about 30 km altitude, which is right on the airport.\n\nI used no learned skill for this: the listed ones all look up data (aircraft, cameras, cables and so on), none of them just centres the map. So I typed \"Singapore Changi Airport\" into the app's search box and pressed Enter.\n\nNothing needed from you.\n\nStep done: yes";

/** GEV's HUD readouts (page text, not named elements) before step 2 and after its search, as the agent's page view showed them. */
const HUD_BEFORE = "SUMMARY\nNORMAL GLOBAL SECTOR 35.00N 82.50W\nNORTH AMERICA\nALT 23000.0KM\nMGRS: 17S LU 6311 7407\n35°00'00.00\"N 082°30'00.00\"W\nCOLL: 19:38:25Z";
const HUD_AFTER = "SUMMARY\nNORMAL METRO SECTOR 1.35N 104.00E\nNORTHERN OCEANIC GRID\nALT 29.9KM\nMGRS: 48N UG 8820 4938\n01°21'04.62\"N 103°59'42.33\"E\nCOLL: 19:38:38Z";
const CONTROLS = [
  { ref: "e5", role: "button", name: "Reset to full globe view" },
  { ref: "e6", role: "button", name: "Tilt map to oblique view" },
  { ref: "e7", role: "button", name: "Back to live at the starting view" },
  { ref: "e8", role: "combobox", name: "Search places, layers and things on the map, or ask GEV" },
];

// ---- a real mission runner on the real TaskRunner, fake host / agent / page port at the edge (as r159_fast_lenient_check)

type Sent = { kind: string; payload: Record<string, unknown> };
function rig(o: { agent: (req: MissionTurnRequest, io: TurnIO, n: number) => Promise<MissionTurnOutcome>; steps: StepPort; pauseWaitMs?: number }) {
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
  const assign = (meta: unknown[]) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin: APP, name: "God's Eye View" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: APP, instruction: "do the steps", steps: meta.map((s) => (s as { instruction: string }).instruction), steps_meta: meta }) } as never);
  const lines = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  const blocked = (): Record<string, unknown> | undefined => sent.find((s) => s.kind === "task.blocked")?.payload;
  return { mr, runner, turns, assign, lines, blocked };
}
const once = (s: object) => ({ ...s, kind: "once", way_hint: "agent" });
async function until(what: string, ok: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i++) {
    if (ok()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.fail(`never happened: ${what}`);
}

// ---- layer and subject checks

test("R175: the agent's own 'I couldn't select an aircraft' is never confirmed, whatever the page shows: one more way, then the owner's question", async () => {
  for (const ending of ["", "\n\nStep done: no", "\n\nStep done: yes"]) {
    const r = rig({
      agent: async (_req, io) => {
        await io.step({ summary: "Ask GEV for departing aircraft at Changi", action: STEP4_TYPED_ACTION, outcome: "ok: Batch completed: 2/2 steps", ok: true });
        return { stop_reason: "end", text: STEP4_SAID + ending };
      },
      steps: { look: async () => [...STEP4_PAGE] },
    });
    await r.assign([once(STEP4)]);
    await r.runner.idle();
    const all = r.lines().join("\n");
    assert.ok(!r.lines().some((l) => /^Step 1 of 1 confirmed/.test(l)), `ending ${JSON.stringify(ending)}:\n${all}`);
    assert.ok(r.lines().some((l) => l === "Step 1 of 1 is not confirmed yet: trying a different way once."), all);
    const q = r.lines().find((l) => /^I stopped at step 1 of 1/.test(l));
    assert.ok(q, all);
    // the owner question says why in the agent's own words (an explicit "Step done: no" keeps the page line alone, as before)
    if (!/no$/.test(ending)) assert.match(q, /"I couldn't select an aircraft on the map", the agent said/);
    assert.equal(r.blocked()?.["block_reason"], "step_unconfirmed");
    assert.equal(r.turns.length, 2, "the one extra try, no more");
  }
});

test("R175: saidNotDone reads the agent's outcome line; a side note in a done step is not a 'could not'", () => {
  assert.equal(saidNotDone(STEP4_SAID), true);
  assert.equal(saidNotDone(`${STEP4_SAID}\n\nStep done: yes`), true, "an answer that says it could not, then 'yes', is still not done");
  assert.equal(saidNotDone("I tried. Step done: no"), true);
  assert.equal(saidNotDone("Unable to find any departing aircraft on the map."), true);
  assert.equal(saidNotDone("Nothing to select: no aircraft readable on the page."), true);
  assert.equal(saidNotDone("The layer did not work. I could not turn it on."), true);
  assert.equal(saidNotDone(STEP3_SAID), false, "step 3: 'the listed ones could not be called here, so I did it by hand' is a side note");
  assert.equal(saidNotDone(STEP2_SAID_1), false);
  assert.equal(saidNotDone("I couldn't find a skill for this, so I typed it into the search box myself. The map is on Changi. Step done: yes"), false);
  assert.equal(saidNotDone(undefined), false);
});

test("R175: unrelated buttons and an echo of what the agent typed are never evidence; a layer's state button is", () => {
  const typed = ["list aircraft departing Changi airport now with callsign, a…"];
  const ev = evidencePage(STEP4.done_when, STEP4_PAGE, typed);
  assert.ok(!ev.includes('button "Clear selected data layers"'), ev.join("\n"));
  assert.ok(!ev.includes('button "Open AI chat"'), ev.join("\n"));
  assert.ok(!ev.some((l) => /list aircraft departing Changi/.test(l)), "the agent's own typed question, echoed as a button");
  assert.ok(ev.includes('button "Live Flights: ON"'), "a state readout is kept");
  assert.ok(ev.includes('page "God\'s Eye View"') && ev.some((l) => l.startsWith("address ")), "page and address lines are kept");
  // a control that names the step's subject is kept
  assert.ok(evidencePage('The "Data layers" panel is open', ['button "Data layers"']).includes('button "Data layers"'));
  // the agent's yes is not enough on those rows either: the old page alone does not accept step 4 on its word
  const v = lenientVerdict({ step: STEP4, page: STEP4_PAGE, said: "I selected one aircraft and posted it. Step done: yes", readable: true, typed, before: ['address "http://127.0.0.1:42003/"'] });
  assert.equal(v.accept, false, JSON.stringify(v));
});

test("R175: step 3's Live Flights row is still accepted when the plan's only name is where the aircraft are ('around Changi')", () => {
  const page = ['page "God\'s Eye View"', 'button "Clear selected data layers"', 'button "Back to live at the starting view"', 'combobox "Search places, layers and things on the map, or ask GEV"', 'button "Live Flights: ON"'];
  const v = lenientVerdict({ step: STEP3, page, said: STEP3_SAID, readable: true });
  assert.equal(v.accept, true, JSON.stringify(v));
  assert.match(v.evidence, /Live Flights: ON/);
  assert.ok(!/Clear selected data layers/.test(v.evidence), v.evidence);
});

test("R175: a watch of 'that same aircraft' does not start when step 4 was skipped: it says so and asks Retry (step 4) / Skip / Stop", async () => {
  let looks = 0;
  const r = rig({ agent: async () => ({ stop_reason: "end", text: STEP4_SAID }), steps: { look: async () => (looks++, [...STEP4_PAGE]), watchRead: async () => assert.fail("the watch must not start") }, pauseWaitMs: 5000 });
  const run = r.assign([once(STEP4), { ...STEP5, kind: "watch", every_s: 30, for_min: 10 }]);
  await until("step 4's question", () => r.lines().some((l) => /^I stopped at step 1 of 2/.test(l)));
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Skip", by: "human:owner" } as never), "steered");
  await until("step 5's question", () => r.lines().some((l) => /^I did not start step 2 of 2/.test(l)));
  const q = r.lines().find((l) => /^I did not start step 2 of 2/.test(l))!;
  assert.match(q, /Follow that same aircraft/);
  assert.match(q, /Nothing was chosen to follow: step 1, which was to choose it, was skipped/);
  assert.match(q, /Reply Retry \(try step 1 again\), Skip \(skip this watch and go on\) or Stop \(end the mission\)/);
  assert.ok(!r.lines().some((l) => /^Check 1 /.test(l)), "no watch check ran");
  // Retry goes back to step 4 (its agent turn runs again)
  const turnsBefore = r.turns.length;
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Retry", by: "human:owner" } as never), "steered");
  await until("step 1 tried again", () => r.turns.length > turnsBefore);
  await until("step 4's question again", () => r.lines().filter((l) => /^I stopped at step 1 of 2/.test(l)).length === 2);
  assert.equal(await r.mr.steer({ task_id: "t1", text: "Stop", by: "human:owner" } as never), "steered");
  await run;
  await r.runner.idle();
  assert.ok(looks > 0);
});

test("R175: nothingChosen: skipped or not-done chooser; a resumed task, a plan with no choosing step and a watch that follows nothing earlier are left alone", () => {
  const s4 = { n: 4, kind: "once" as const, ...STEP4 };
  const s5 = { n: 5, ...STEP5 };
  assert.match(nothingChosen(s5, [s4], [{ step: 4, confirmed: false, skipped: true }])?.why ?? "", /step 4, which was to choose it, was skipped/);
  assert.equal(nothingChosen(s5, [s4], [{ step: 4, confirmed: false, skipped: true }])?.chooser, 4);
  assert.match(nothingChosen(s5, [s4], [{ step: 4, confirmed: false }])?.why ?? "", /was not done/);
  assert.equal(nothingChosen(s5, [s4], [{ step: 4, confirmed: true }]), undefined, "chosen");
  assert.equal(nothingChosen(s5, [s4], []), undefined, "a resumed task: the choosing step ran before, cannot tell");
  assert.equal(nothingChosen(s5, [{ n: 1, kind: "once", instruction: "Open the app.", goal: "" }], [{ step: 1, confirmed: true }]), undefined, "no choosing step: the watch picks its own target");
  assert.equal(nothingChosen({ n: 2, instruction: "Watch the Live Flights count for 5 minutes.", goal: "" }, [s4], [{ step: 4, confirmed: false, skipped: true }]), undefined, "a watch that follows nothing earlier");
});

// ---- known place checks

test("R177: positions in the common readout forms: N/E letters, degree signs, words, degrees-minutes-seconds", () => {
  const near = (got: Array<{ lat: number; lon: number }>, lat: number, lon: number) => got.some((p) => Math.abs(p.lat - lat) < 0.01 && Math.abs(p.lon - lon) < 0.01);
  assert.ok(near(positionsOf(["text \"NORMAL METRO SECTOR 1.35N 104.00E\""]), 1.35, 104));
  assert.ok(near(positionsOf(["1.35°N 104.00°E"]), 1.35, 104));
  assert.ok(near(positionsOf(["1.36° north, 103.99° east"]), 1.36, 103.99));
  assert.ok(near(positionsOf(["text \"01°21'51.84\"N 103°59'29.40\"E\""]), 1.3644, 103.9915));
  assert.ok(near(positionsOf(["01°21'04.62\"N 103°59'42.33\"E"]), 1.3513, 103.9951));
  assert.ok(near(positionsOf(["35°00'00.00\"N 082°30'00.00\"W"]), 35, -82.5));
  assert.ok(near(positionsOf(["01°21′51″N 103°59′29″E"]), 1.3642, 103.9914));
  assert.ok(near(positionsOf(["33°56'S 151°10'E"]), -33.9333, 151.1667));
  assert.deepEqual(positionsOf(["ALT 29.9KM", "COLL: 19:38:38Z", "GSD: 11.21M NIIRS: 1.5"]), []);
  assert.deepEqual(readoutLines(HUD_AFTER), ["NORMAL METRO SECTOR 1.35N 104.00E", "01°21'04.62\"N 103°59'42.33\"E"]);
});

test("R177: the step check's page read (LearnService.look) carries the map's position readout from the page text", async () => {
  let view: PaneView = { url: `${APP}/`, title: "God's Eye View", viewport: { w: 1280, h: 720 }, refs: CONTROLS.map((c) => ({ ...c, box: { x: 0, y: 0, w: 10, h: 10 } })), text: HUD_AFTER };
  const port: LearnPanePort = { view: async () => view, app: () => ({ name: "God's Eye View", origin: APP }), exec: async () => ({ ok: true }) };
  const svc = new LearnService({ panes: port, store: new MemStore(), settleMs: 0, sleep: async () => {} });
  const lines = await svc.look("p1");
  assert.ok(lines.includes('text "NORMAL METRO SECTOR 1.35N 104.00E"'), lines.join("\n"));
  assert.ok(lines.includes('text "01°21\'04.62"N 103°59\'42.33"E"'), lines.join("\n"));
  assert.ok(lines.includes('combobox "Search places, layers and things on the map, or ask GEV"'), "the named elements stay");
  view = { ...view, text: "## CAMERAS\nNO PLACE LEFT BEHIND\nALT 29.9KM" };
  assert.ok(!(await svc.look("p1")).some((l) => l.startsWith("text ")), "page text without a position adds no line");
});

test("R177: Changi's coordinates are known from the step's words; the first try's search (map at 1.35N 104.00E) is accepted at once", async () => {
  assert.deepEqual(knownPlaceIn(`${STEP2.instruction} ${STEP2.done_when}`)?.name, "Singapore Changi Airport");
  assert.equal(knownPlaceIn("Sydney")?.name, "Sydney");
  assert.equal(knownPlaceIn("the airport")?.name, undefined, "a kind word alone names no place");
  const before = ['page "God\'s Eye View"', 'address "http://127.0.0.1:42003/"', 'text "NORMAL GLOBAL SECTOR 35.00N 82.50W"'];
  const after = ['page "God\'s Eye View"', 'address "http://127.0.0.1:42003/"', 'text "NORMAL METRO SECTOR 1.35N 104.00E"', 'text "01°21\'04.62"N 103°59\'42.33"E"', ...CONTROLS.map((c) => `${c.role} "${c.name}"`)];
  const v = lenientVerdict({ step: STEP2, page: after, said: STEP2_SAID_1, readable: true, before });
  assert.equal(v.accept, true, JSON.stringify(v));
  assert.match(v.evidence, /^the map is at 1\.35, 104, which is Singapore Changi Airport$/);
  // only the degrees-minutes-seconds readout on the page: still near Changi
  const dmsOnly = lenientVerdict({ step: STEP2, page: ['page "God\'s Eye View"', 'text "01°21\'51.84"N 103°59\'29.40"E"'], said: STEP2_SAID_1, readable: true });
  assert.equal(dmsOnly.accept, true, JSON.stringify(dmsOnly));
  assert.match(dmsOnly.evidence, /Singapore Changi Airport/);
  // the map somewhere else is refused, by the known coordinates
  assert.match(lenientVerdict({ step: STEP2, page: before, said: STEP2_SAID_1, readable: true }).failure ?? "", /another place than Singapore Changi Airport/);
  // A skill step's map check knows Changi too
  assert.match(placeEvidence(STEP2, after, []), /which is Singapore Changi Airport/);
  // a step that does something else on the map around Changi is not judged by where the map is
  assert.equal(lenientVerdict({ step: STEP4, page: after, said: "Done. Step done: yes", readable: true, before }).accept, false);
});

test("R177: the runner confirms step 2 on its first try with the run's own page read (no 'trying a different way once')", async () => {
  let n = 0;
  const pages = [
    ['page "God\'s Eye View"', 'address "http://127.0.0.1:42003/"', 'text "NORMAL GLOBAL SECTOR 35.00N 82.50W"', 'text "35°00\'00.00"N 082°30\'00.00"W"', ...CONTROLS.map((c) => `${c.role} "${c.name}"`)],
    ['page "God\'s Eye View"', 'address "http://127.0.0.1:42003/"', 'text "NORMAL METRO SECTOR 1.35N 104.00E"', 'text "01°21\'04.62"N 103°59\'42.33"E"', ...CONTROLS.map((c) => `${c.role} "${c.name}"`)],
  ];
  const r = rig({
    agent: async (_req, io) => {
      n++;
      await io.step({ summary: "Focus search box and fly to Changi airport", action: 'clicked e8, then typed "Singapore Changi Airport" into e8 and submitted', outcome: "ok: Batch completed: 2/2 steps", ok: true });
      return { stop_reason: "end", text: STEP2_SAID_1 };
    },
    steps: { look: async () => [...pages[n === 0 ? 0 : 1]!] },
  });
  await r.assign([{ instruction: "Open the God's Eye View app and wait for the map to finish loading.", goal: "", done_when: "The app's map is shown.", kind: "once", way_hint: "agent" }, once(STEP2)]);
  await r.runner.idle();
  const all = r.lines().join("\n");
  assert.ok(r.lines().some((l) => /^Step 2 of 2 confirmed \(agent, lenient\): the map is at 1\.35, 104, which is Singapore Changi Airport/.test(l)), all);
  assert.ok(!/Step 2 of 2 is not confirmed yet/.test(all), all);
});

// ---- review t99bb8177 & v1.0.14 step_check tests (merged from review_t99bb8177_r159_lenient_accepts_failure, review_t99bb8177_v1014_recheck, step_check_v1014) ----

const lenientSaid = "I did the step. Step done: yes";
const liveCheckStep = { instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when };
const offCheckStep = { instruction: "Turn the Live Flights layer off.", goal: "Live Flights hidden", done_when: "The Live Flights layer is OFF" };

test("review R159: a negated ON word ('not enabled', 'not active') is not the layer being on", () => {
  for (const row of ['switch "Live Flights: not enabled"', 'status "Live Flights: not active"']) {
    const v = lenientVerdict({ step: liveCheckStep, page: [row], said: lenientSaid, readable: true });
    assert.equal(v.accept, false, `${row} was accepted with evidence: ${v.evidence}`);
  }
});

test("review R159: 'failed to turn on' / 'unable to turn on' is a failure, not the layer being on", () => {
  for (const row of ['status "Live Flights failed to turn on"', 'text "Live Flights: unable to turn on"']) {
    const v = lenientVerdict({ step: liveCheckStep, page: [row], said: lenientSaid, readable: true });
    assert.equal(v.accept, false, `${row} was accepted with evidence: ${v.evidence}`);
  }
});

test("review R159: a switch still [on] is refused for a turn-off step even when another row mentions 'off'", () => {
  const step = { instruction: "Turn the Live Flights layer off.", goal: "Live Flights hidden", done_when: "The Live Flights layer is OFF" };
  const v = lenientVerdict({ step, page: ['switch "Live Flights" [on]', 'status "Live Flights could not be turned off"'], said: lenientSaid, readable: true });
  assert.equal(v.accept, false, `accepted with evidence: ${v.evidence}`);
});

test("review R159: a 'not found' message mid-line is error text, and any position readout is not the map having moved there", () => {
  const step = { instruction: SEARCH.instruction, goal: SEARCH.goal, done_when: SEARCH.done_when };
  const v = lenientVerdict({ step, page: ['text "51.50N 0.12W"', 'status "Singapore Changi Airport not found"'], said: lenientSaid, readable: true });
  assert.equal(v.accept, false, `accepted with evidence: ${v.evidence}`);
});

test("recheck A: switch [on] with a status note 'not limited' is a real ON, accepted", () => {
  const page = ['switch "Live Flights" [on]', 'status "Live Flights: ON (live feed, not limited)"'];
  const v = lenientVerdict({ step: liveCheckStep, page, said: lenientSaid, readable: true });
  assert.equal(v.accept, true, `refused: ${v.failure ?? v.evidence}`);
});

test("recheck B: 'ON, no error' (singular) is accepted like 'ON, no errors'", () => {
  const v = lenientVerdict({ step: liveCheckStep, page: ['status "Live Flights: ON, no error"'], said: lenientSaid, readable: true });
  assert.equal(v.accept, true, `refused: ${v.failure ?? v.evidence}`);
});

test("recheck C: FALLBACK with a count and a reason '(no live feed)' is accepted like plain FALLBACK with a count", () => {
  const v = lenientVerdict({ step: liveCheckStep, page: ['switch "Live Flights: FALLBACK (no live feed)"', 'text "69 aircraft"'], said: lenientSaid, readable: true });
  assert.equal(v.accept, true, `refused: ${v.failure ?? v.evidence}`);
});

test("recheck D: readsEarlierAnswer: a literal icao24 is enough when the skill also takes callsign (commandArgs namedOne)", () => {
  assert.equal(readsEarlierAnswer({ icao24: "7c6b2d" }, ["icao24", "callsign"]), false);
});

test("recheck E: after the owner's Retry, a map already moved during the refused tries is not called 'unmoved'", async () => {
  const london = ['textbox "Search"', 'text "51.50N 0.12W"'];
  const moved = ['textbox "Search"', 'text "1.35N 103.99E"'];
  let page = [...london];
  const r = rig({
    agent: async () => {
      const n = r.turns.length;
      if (n === 1) return { stop_reason: "end", text: "Typed it. Step done: yes" };
      if (n === 2) page = [...moved];
      return { stop_reason: "end", text: n <= 3 ? "Not sure it is the airport. Step done: no" : "The map is on the airport. Step done: yes" };
    },
    steps: { look: async () => [...page] },
  });
  const typeStep = { step_no: 1, instruction: "Type a place into the search box", goal: "the search box has text", done_when: 'the "Search" textbox shows', kind: "once", way_hint: "agent" };
  const searchStep = { step_no: 2, instruction: SEARCH.instruction, goal: SEARCH.goal, done_when: SEARCH.done_when, kind: "once", way_hint: "agent" };
  await r.assign([typeStep, searchStep]);
  await until("step 1 confirmed", () => r.lines().some((l) => /^Step 1 of 2 confirmed/.test(l)));
  await until("the owner's question for step 2", () => r.lines().filter((l) => /^I stopped at step 2 of 2/.test(l)).length === 1);
  await r.mr.steer({ task_id: "t1", text: "retry", by: "owner" });
  await until("the retry ended", () => r.turns.length === 4 && (r.lines().some((l) => /^Step 2 of 2 confirmed/.test(l)) || r.lines().filter((l) => /^I stopped at step 2 of 2/.test(l)).length === 2));
  const ok = r.lines().some((l) => /^Step 2 of 2 confirmed/.test(l));
  if (!ok) await r.mr.steer({ task_id: "t1", text: "stop", by: "owner" });
  await r.runner.idle();
  assert.ok(ok, `the retry's done map move (51.50N 0.12W before the step, 1.35N 103.99E now) was refused:\n${r.lines().join("\n")}`);
});

test("v1.0.14: ON, active and FALLBACK with a count are still accepted; 'no errors' is not a failure", () => {
  for (const page of [['switch "Live Flights: ON"'], ['switch "Live Flights: active"'], ['switch "Live Flights: FALLBACK"', 'text "76 aircraft"'], ['status "Live Flights: ON, no errors"']]) {
    const v = lenientVerdict({ step: liveCheckStep, page, said: lenientSaid, readable: true });
    assert.equal(v.accept, true, `${page.join(" | ")} refused: ${v.failure ?? v.evidence}`);
  }
});

test("v1.0.14: a turn-off step is accepted when the switch says [off], refused when it says [on]", () => {
  assert.equal(lenientVerdict({ step: offCheckStep, page: ['switch "Live Flights" [off]'], said: lenientSaid, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step: offCheckStep, page: ['switch "Live Flights" [on]'], said: lenientSaid, readable: true }).accept, false);
  assert.equal(lenientVerdict({ step: offCheckStep, page: ['switch "Live Flights" [on]', 'text "Live Flights: off"'], said: lenientSaid, readable: true }).accept, false);
});

test("v1.0.14: no known coordinates: a readout equal to the one before the step is not the map having moved; a new one is", () => {
  const step = { instruction: SEARCH.instruction, goal: SEARCH.goal, done_when: SEARCH.done_when };
  const before = ['text "51.50N 0.12W"'];
  assert.equal(lenientVerdict({ step, page: ['text "51.50N 0.12W"'], before, said: lenientSaid, readable: true }).accept, false);
  assert.equal(lenientVerdict({ step, page: ['text "1.35N 103.99E"'], before, said: lenientSaid, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step, page: ['text "1.35N 103.99E"'], said: lenientSaid, readable: true }).accept, true);
});

test("v1.0.14 lows: FALLBACK with any reason text is a working ON, with or without a count", () => {
  for (const page of [['switch "Live Flights: FALLBACK (no live feed)"'], ['switch "Live Flights: FALLBACK (no live feed)"', 'text "69 aircraft"'], ['switch "Live Flights: FALLBACK (feed failed, not live)"'], ['switch "Live Flights: FALLBACK"']]) {
    const v = lenientVerdict({ step: liveCheckStep, page, said: lenientSaid, readable: true });
    assert.equal(v.accept, true, `${page.join(" | ")} refused: ${v.failure ?? v.evidence}`);
  }
});

test("v1.0.14 lows: a negation counts only just before the ON word; a control that says [on] wins; failure wording still refused", () => {
  assert.equal(lenientVerdict({ step: liveCheckStep, page: ['switch "Live Flights" [on]', 'status "Live Flights: not enabled"'], said: lenientSaid, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step: liveCheckStep, page: ['status "Live Flights: ON (not limited)"'], said: lenientSaid, readable: true }).accept, true);
  assert.equal(lenientVerdict({ step: liveCheckStep, page: ['status "Live Flights: ON, no problem"'], said: lenientSaid, readable: true }).accept, true);
  for (const row of ['switch "Live Flights: not enabled"', 'status "Live Flights: could not turn on"', 'status "Live Flights: failed to turn on"', 'status "Live Flights: never active"']) {
    assert.equal(lenientVerdict({ step: liveCheckStep, page: [row], said: lenientSaid, readable: true }).accept, false, row);
  }
});
