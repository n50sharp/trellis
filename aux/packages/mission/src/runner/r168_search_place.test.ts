// R168 (Cheng 7 Dec, v1.0.14 Test M2): (a) a search/place step types into a CLEARED box and presses Enter, and a skill that did is confirmed only when the
// map is near the place; (b) Live Flights ON / FALLBACK / STALE with a count is done, and the step prompt forbids reloads and re-toggles.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner } from "./run.ts";
import { isPlaceStep, lenientVerdict, placeEvidence, LAYER_ON_RULE, NO_RELOAD_RULE, SEARCH_BOX_RULE } from "./step_check.ts";
import type { StepPort, StepSkillCall } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome, MissionTurnRequest } from "./types.ts";
import { replaySkill } from "../learn/replay.ts";
import type { ExecAction, LearnPanePort, LearnStep, PaneView } from "../learn/types.ts";

const APP = "http://127.0.0.1:42003";
const PLACE_STEP = {
  instruction: "Put Singapore Changi Airport in view on the map.",
  goal: "Singapore Changi Airport is in view on the map",
  done_when: "The map is centred on Singapore Changi Airport",
  kind: "once",
  way_hint: { skill: "Type [place] into the app's location search box, without submitting", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99" } },
};
const DROPDOWN = ['page "God\'s Eye View"', 'text "6.71N 175.21E"', 'option "Go to Singapore Changi AirpSingapore Changi Airportort PLACE OR COORDINATES"'];
const AT_CHANGI = ['page "God\'s Eye View"', 'text "1.35N 103.99E"', 'text "Serangoon, Singapore"'];

function rig(look: () => string[], agentText = "I looked. Step done: yes") {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  const skillCalls: StepSkillCall[] = [];
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agent: MissionAgentPort = { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: agentText } as MissionTurnOutcome) };
  const steps: StepPort = { runSkill: async (p) => (skillCalls.push(p), { status: "done", message: "typed" }), look: async () => look() };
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
  return { runner, assign, turns, skillCalls, lines };
}

test("R168a: a skill step that put a place in view is NOT confirmed by the open dropdown when the map did not move; the agent try follows", async () => {
  const r = rig(() => [...DROPDOWN]);
  await r.assign([PLACE_STEP]);
  await r.runner.idle();
  assert.equal(r.skillCalls.length, 1);
  assert.equal(r.skillCalls[0]!.search, true, "the skill is told this is a search step (clear + Enter)");
  assert.ok(!r.lines().some((l) => /confirmed \(skill\)/.test(l)), r.lines().join("\n"));
  assert.ok(r.turns.length >= 1, "not confirmed: the normal extra try runs");
});

test("R168a: a skill step is confirmed when the map reads near the place", async () => {
  const r = rig(() => [...AT_CHANGI]);
  await r.assign([PLACE_STEP]);
  await r.runner.idle();
  assert.ok(r.lines().some((l) => /confirmed \(skill\): the map is at 1\.35, 103\.99, which is Singapore Changi Airport/.test(l)), r.lines().join("\n"));
  assert.equal(r.turns.length, 0);
});

test("R168a: placeEvidence: near, far, and moved-since-before when no coordinates are known; isPlaceStep skips layer steps", () => {
  const step = { instruction: "Put Singapore Changi Airport in view on the map.", goal: "", done_when: "The map is centred on Singapore Changi Airport" };
  const places = [{ name: "Singapore Changi Airport", lat: 1.35, lon: 103.99 }];
  assert.match(placeEvidence(step, AT_CHANGI, places), /Changi/);
  assert.equal(placeEvidence(step, DROPDOWN, places), "");
  assert.equal(placeEvidence(step, DROPDOWN, [], DROPDOWN), "", "unmoved");
  // R177: Changi is a well-known place now (its coordinates come from the step's words); a place with no known coordinates still uses moved-since-before
  assert.match(placeEvidence(step, AT_CHANGI, [], DROPDOWN), /which is Singapore Changi Airport/);
  const unknown = { instruction: "Put Serangoon Gardens in view on the map.", goal: "", done_when: "The map is centred on Serangoon Gardens" };
  assert.match(placeEvidence(unknown, AT_CHANGI, [], DROPDOWN), /the map shows a position/);
  assert.equal(placeEvidence(unknown, DROPDOWN, [], DROPDOWN), "", "unmoved");
  const drop = ['combobox "Search places: Singapore Changi Airport"', 'option "Go to Singapore Changi Airport PLACE OR COORDINATES"'];
  assert.equal(placeEvidence(step, drop, []), "", "the box and its dropdown prove nothing");
  assert.match(placeEvidence(step, ['text "Singapore Changi Airport"'], []), /Changi/, "a readout row with the name, no coordinates on the page");
  assert.equal(isPlaceStep(step), true);
  assert.equal(isPlaceStep({ instruction: "Turn the Live Flights layer on", goal: "", done_when: "Live Flights shows ON" }), false);
});

test("R168a: replaySkill with search: the typed box is cleared and Enter follows the last typing; not for a skill that presses Enter, not without search", async () => {
  const run = async (steps: LearnStep[], search: boolean) => {
    const acts: ExecAction[] = [];
    const port: LearnPanePort = {
      view: async (): Promise<PaneView> => ({ url: "http://x.test/", title: "t", viewport: { w: 1000, h: 800 }, refs: [{ ref: "e1", role: "combobox", name: "Search places", box: { x: 10, y: 10, w: 200, h: 30 } }] }),
      app: () => ({ name: "x", origin: "http://x.test" }),
      exec: async (_p, a) => (acts.push(a), { ok: true }),
    };
    const target = { role: "combobox", name: "Search places", point: { x: 20, y: 20 }, vw: 1000, vh: 800 };
    const skill = { id: "s", title: "Type place", data: { v: 1 as const, app: { name: "x", origin: "http://x.test" }, name: "type place", start_url: "http://x.test/", steps: steps.map((s) => (s.kind === "type" ? { ...s, target } : s)) } };
    await replaySkill(port, "p1", skill as never, { as: "agent", settleMs: 0, sleep: async () => {}, ...(search ? { search: true } : {}) });
    return acts;
  };
  const typed: LearnStep = { kind: "type", text: "Changi" } as LearnStep;
  const a = (await run([typed], true)).find((x) => x.kind === "type") as Extract<ExecAction, { kind: "type" }>;
  assert.equal(a.clear, true);
  assert.equal(a.submit, true, "Enter appended to a skill that ends on a type");
  const b = (await run([typed, { kind: "key", key: "Enter" } as LearnStep], true)).find((x) => x.kind === "type") as Extract<ExecAction, { kind: "type" }>;
  assert.equal(b.clear, true);
  assert.equal(b.submit, undefined, "the skill presses Enter itself");
  const c = (await run([typed], false)).find((x) => x.kind === "type") as Extract<ExecAction, { kind: "type" }>;
  assert.equal(c.clear, undefined);
  assert.equal(c.submit, undefined);
});

test("R168b: Live Flights row 'STALE' with a count (and FALLBACK) is done; STALE without a count is not; the agent's 'no' is still a veto", () => {
  const step = { instruction: "Turn the Live Flights layer on so aircraft are drawn over the airport.", goal: "", done_when: "The Live Flights layer reads ON" };
  const stale = ['switch "Live Flights: 14.4K — STALE · OpenSky Network · Source snapshot 4 min old"'];
  const v = lenientVerdict({ step, page: stale, said: "Step done: yes", readable: true });
  assert.equal(v.accept, true, JSON.stringify(v));
  assert.equal(lenientVerdict({ step, page: ['switch "Live Flights: FALLBACK · adsb.lol · no live feed"'], said: "Step done: yes", readable: true }).accept, true);
  assert.equal(lenientVerdict({ step, page: ['switch "Live Flights: STALE"'], said: "Step done: yes", readable: true }).accept, false);
  assert.equal(lenientVerdict({ step, page: stale, said: "Step done: no", readable: true }).accept, false);
});

test("R168b: the step prompt carries the no-reload, layer-is-on and search-box rules", async () => {
  const r = rig(() => ['switch "Live Flights: 14.4K — STALE · OpenSky Network"'], "Live Flights is on. Step done: yes");
  await r.assign([{ instruction: "Turn the Live Flights layer on", goal: "Live Flights on", done_when: "Live Flights shows ON", kind: "once", way_hint: "agent" }]);
  await r.runner.idle();
  const p = r.turns[0]!.text ?? "";
  for (const rule of [NO_RELOAD_RULE, LAYER_ON_RULE, SEARCH_BOX_RULE]) assert.ok(p.includes(rule), rule);
  assert.match(p, /F5/);
});
