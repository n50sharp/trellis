// D109c (Kheira v1.0.8; CHANGELOG D109c): mission steps use the app's own commands. The planner is given the app's command skills, plans
// find-by-command then watch-by-command, and the runner calls them (reads only; a change command asks first). The app here is a FAKE set of
// commands; the planner, the plan check, the step specs, the command way and the mission runner are the real ones. No app, no network.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { collectAppAbilities, type AbilitySkill } from "../plan/abilities.ts";
import { createCommandWay, type CommandTool } from "../plan/command_step.ts";
import { parsePlanReply, planningPrompt } from "../plan/turn.ts";
import type { PlanContext } from "../plan/parse.ts";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { createMissionRunner } from "./run.ts";
import { specsOf, type StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";

/** The fake app: a place-name area fails (the D108h lead), numbers answer; the track grows by one point at every call. */
function fakeApp() {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  let points = 0;
  const call = async (_way: unknown, step: ToolStep) => {
    calls.push({ tool: step.tool, args: step.args });
    if (step.tool === "aircraft_in_area") {
      const area = step.args["area"] as Record<string, unknown>;
      if (area["place"] !== undefined) return { ok: false, error: 'the tool reported an error (No place matched "Changi Airport")' };
      return {
        ok: true,
        data: {
          summary: "3 aircraft in the requested circle.",
          data: {
            rows: [
              { id: "aaa111", callsign: "PARKED1", lat: 1.359, lon: 103.989, altitude_m: 0, on_ground: true, vertical_rate_mps: 0 },
              { id: "76cd71", callsign: "SIA321", lat: 1.39, lon: 104.01, altitude_m: 900, on_ground: false, vertical_rate_mps: 9.5 },
              { id: "bbb222", callsign: "CRUISE9", lat: 1.5, lon: 104.2, altitude_m: 11000, on_ground: false, vertical_rate_mps: 0 },
            ],
          },
        },
      };
    }
    if (step.tool === "get_aircraft_track") {
      points++;
      const row = (i: number) => ({ time: new Date(1_800_000_000_000 + i * 30_000).toISOString(), lat: 1.39 + i / 100, lon: 104.01 + i / 100, altitude_m: 900 + i * 100, on_ground: false });
      return { ok: true, data: { icao24: step.args["icao24"], points: Array.from({ length: points }, (_v, i) => row(i + 1)) } };
    }
    return { ok: true, data: { done: true } };
  };
  const way = (tool: string, args: Record<string, unknown>, kind: "read" | "change" = "read"): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args, kind }] });
  const skills: Record<string, ToolWay> = {
    "Aircraft in an area": way("aircraft_in_area", { area: { lat: 25, lon: 121, radius_km: 100 } }),
    "Aircraft track": way("get_aircraft_track", { icao24: "00dead" }),
    "Clear the map": way("clear_map", { all: true }, "change"),
  };
  const find = (approve?: CommandTool["approve"]) => async (_pane: string, name: string): Promise<CommandTool | undefined> => {
    const w = skills[name];
    return w ? { title: name, way: w, client: { origin, call }, ...(approve ? { approve } : {}) } : undefined;
  };
  return { calls, find, skills };
}

const card: AbilitySkill[] = [
  { name: "Aircraft in an area", inputs: [], goal: "Lists the aircraft inside an area", status: "working", command: { tool: "aircraft_in_area", inputs: ["area.lat", "area.lon", "area.radius_km"], reads_only: true, answers: ["id", "callsign", "altitude_m", "on_ground", "vertical_rate_mps"] } },
  { name: "Aircraft track", inputs: [], goal: "Recent positions of one aircraft", status: "working", command: { tool: "get_aircraft_track", inputs: ["icao24"], reads_only: true } },
  { name: "Clear the map", inputs: [], goal: "Removes every mark", status: "working", command: { tool: "clear_map", inputs: ["all"], reads_only: false } },
];

async function context(): Promise<PlanContext> {
  const minions = [{ node_id: "n1", name: "ryzen", capabilities: [], pane_apps: [] }];
  const abilities = await collectAppAbilities(async () => ({ skills: card }))({ apps: [origin], minions });
  return {
    mission: { mission_id: "mis-1", objective: "Find an aircraft leaving Changi airport and track it for 10 minutes", success_criteria: ["tracked"], scope: null, apps: [origin], time_window: null, constraints: [], interests: [], state: "draft", plan_revision: 0 },
    allowed_apps: [origin],
    minions,
    app_abilities: abilities,
  };
}

const base = { assignee: "minion:n1", app_origin: origin, criterion_refs: [1] };
const plannerReply = JSON.stringify({
  steps: [
    {
      ...base,
      instruction: "List the aircraft that have just left Changi airport",
      done_when: "an aircraft leaving Changi is chosen",
      way_hint: { skill: "command:Aircraft in an area", inputs: { "area.place": "Changi Airport", "area.lat": 1.36, "area.lon": 103.99, "area.radius_km": 30, pick: "on_ground=false; vertical_rate_mps>0; lowest altitude_m" } },
    },
    { ...base, instruction: "Track that aircraft for 10 minutes", done_when: "10 minutes of positions", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Aircraft track", inputs: { icao24: "@id" } } },
  ],
});

function rig(steps: StepPort) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  const blobs: string[] = [];
  const clock = { now: 1_000_000 };
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = { runTurn: async (req) => (turns.push(req), { stop_reason: "end", text: '{"readable":true,"detail":"looked at the map"}' }) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => (blobs.push(t), "sha256:x"),
    sender,
    steps,
    watchClock: { now: () => clock.now, sleep: async (ms) => void (clock.now += ms) },
    pauseWaitMs: 20,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const run = async (steps_meta: unknown[]): Promise<void> => {
    await runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin, name: "Map" }, body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the steps", steps_meta }) } as never);
    await runner.idle();
  };
  const progress = () => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return { turns, blobs, run, progress };
}

test("the Changi objective is planned and watched through the app's own commands, read-only", async () => {
  const ctx = await context();
  const prompt = planningPrompt(ctx);
  assert.match(prompt, /command "Aircraft in an area".*inputs=\[area as \{lat, lon, radius_km\} \(give area\.lat, area\.lon, area\.radius_km, or area as one JSON object, never a plain name\)\].*Lists the aircraft inside an area/);
  assert.match(prompt, /command "Aircraft track"/);
  assert.match(prompt, /command:<name>/);

  const parsed = parsePlanReply(plannerReply, ctx);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  const specs = specsOf({ instruction: "x", steps_meta: parsed.steps });
  assert.deepEqual(specs.map((s) => [s.kind, s.way_hint, s.command?.name]), [["once", "direct", "Aircraft in an area"], ["watch", "direct", "Aircraft track"]]);

  const app = fakeApp();
  const way = createCommandWay({ find: app.find() });
  // watchRead stands for the runner's call of watchCommand (see the last test)
  const r = rig({ look: async () => ['page "Map"'], direct: way.direct, watchCommand: way.watch, watchRead: way.watch });
  await r.run(parsed.steps);

  assert.deepEqual(app.calls.slice(0, 2).map((c) => c.args), [{ area: { place: "Changi Airport" } }, { area: { lat: 1.36, lon: 103.99, radius_km: 30 } }], "the place name once, then its numbers once");
  const watched = app.calls.slice(2);
  assert.ok(watched.length >= 20, `one track call per check, got ${watched.length}`);
  assert.ok(watched.every((c) => c.tool === "get_aircraft_track" && c.args["icao24"] === "76cd71"), "the aircraft the find step chose, never the one learned while exploring");
  const lines = r.progress().filter((t) => /^Check \d+/.test(t));
  assert.equal(lines.length, watched.length);
  assert.match(lines[0]!, /SIA321.*position 1\.4000, 104\.0200.*altitude 1000 m/);
  assert.match(lines[1]!, /SIA321.*position 1\.4100, 104\.0300.*altitude 1100 m/);
  assert.equal(r.turns.length, 0, "no agent turn: no clicks, no screenshots");
  const result = JSON.parse(r.blobs.at(-1)!) as { step_results: Array<{ way: string; confirmed: boolean; evidence: string }> };
  assert.equal(result.step_results[0]!.way, "direct");
  assert.match(result.step_results[0]!.evidence, /SIA321/);
});

test("a change command is never called without approval, and never by a watch", async () => {
  const app = fakeApp();
  const spec = specsOf({ instruction: "x", steps_meta: [{ instruction: "Clear the map", way_hint: "command:Clear the map" }] })[0]!;
  const unasked = createCommandWay({ find: app.find() });
  assert.equal((await unasked.direct({ pane_id: "p", step: spec })).status, "needs_input");
  const refused = createCommandWay({ find: app.find(async () => false) });
  assert.equal((await refused.direct({ pane_id: "p", step: spec })).status, "needs_input");
  const watching = createCommandWay({ find: app.find(async () => true) });
  assert.equal((await watching.watch({ pane_id: "p", step: spec })).readable, false);
  assert.deepEqual(app.calls, []);
  assert.equal((await watching.direct({ pane_id: "p", step: spec })).status, "done");
  assert.deepEqual(app.calls.map((c) => c.tool), ["clear_map"]);
});

test("the runner reads a command watch step with watchCommand", async () => {
  const app = fakeApp();
  const way = createCommandWay({ find: app.find() });
  const r = rig({ look: async () => [], direct: way.direct, watchCommand: way.watch });
  await r.run([{ instruction: "Track it", kind: "watch", every_s: 30, for_min: 1, done_when: "x", way_hint: { skill: "command:Aircraft track", inputs: { icao24: "76cd71" } } }]);
  assert.ok(app.calls.length > 0);
});
