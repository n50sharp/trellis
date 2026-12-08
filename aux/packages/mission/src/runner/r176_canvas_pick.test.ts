// R176 (Kheira; CHANGELOG R176): Changi run on Ryzen v1.0.16 (docs/e2e-ryzen/2026-12-08/M1-chat-v116-run1.txt): the find/pick step went to the
// agent with "pick on screen", but God's Eye View draws its aircraft only on the map canvas (no page text) and the machine has no image model; the
// agent could not call the app's commands either, and ended on web_fetch of OpenSky and a click on a screen point. Now:
//   - a find/pick step with the app's read command whose answer is current is done by it: the pick is shown on screen with the app's own show
//     command (R165, its lat/lon from the answer) and its callsign posted;
//   - an answer still old after one more look (R166/R173) is never a silent pick: the agent is told the age, to look once more with the app's
//     commands (app_op) or use the freshest source, and to say plainly how old the data it uses is;
//   - the step prompt tells the agent how to run the app's commands (app_op; reads without asking) and to show a pick with the show command.
// Real mission runner, real command way; a fake app (its commands) and a fake agent at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createCommandWay, type CommandTool } from "../plan/command_step.ts";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { createMissionRunner } from "./run.ts";
import { skillPromptLines, type StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";
const T0 = Date.parse("2026-12-07T19:45:00Z");
const hms = (ms: number): string => new Date(ms).toISOString().slice(11, 19);

type Row = Record<string, unknown>;
function fakeApp(o: { rows: () => Row[] }) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const call = async (_way: unknown, step: ToolStep) => {
    calls.push({ tool: step.tool, args: step.args });
    if (step.tool === "aircraft_in_area") return { ok: true, data: { summary: "aircraft in the circle", data: { rows: o.rows() } } };
    if (step.tool === "show_in_app") return { ok: true, data: { shown: true } };
    return { ok: true, data: {} };
  };
  const way = (tool: string, args: Record<string, unknown>): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args, kind: "read" }] });
  const skills: Record<string, ToolWay> = {
    "Aircraft in area": way("aircraft_in_area", { area: { lat: 25, lon: 121, radius_km: 100 } }),
    "Show in app": way("show_in_app", { area: { lat: 37.5, lon: -95, radius_km: 1000 } }),
  };
  const tool = (name: string): CommandTool | undefined => (skills[name] ? { title: name, way: skills[name]!, client: { origin, call } } : undefined);
  return { calls, find: async (_p: string, name: string) => tool(name), showTool: async (_p: string, not: string) => (not === "Show in app" ? undefined : tool("Show in app")) };
}
const row = (id: string, callsign: string, time: string, lat = 1.3712, lon = 103.9921): Row => ({ icao24: id, callsign, lat, lon, altitude_m: 600, on_ground: false, vertical_rate_mps: 6, time });

function rig(app: ReturnType<typeof fakeApp>, appSkills?: StepPort["appSkills"]) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  const blobs: string[] = [];
  const clock = { now: T0 };
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      return { stop_reason: "end", text: "I ran Aircraft in area once more with app_op: still data from 12:32Z, over 7 hours old, so I picked nothing from it. The freshest source I reached gave SIA5, data 20 seconds old. Step done: yes" };
    },
  };
  const way = createCommandWay({ find: app.find, showTool: app.showTool, now: () => clock.now });
  // a canvas-only map: the page has no text for any aircraft
  const steps: StepPort = { look: async () => ['button "Layers"', 'combobox "Search places"'], direct: way.direct, watchCommand: way.watch, watchRefresh: way.refresh, ...(appSkills ? { appSkills } : {}) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent, allowOrigin: () => true, storeBlob: async (t) => (blobs.push(t), "sha256:x"), sender, steps,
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
  const progress = (): string[] => sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload["text"] ?? ""));
  return { turns, blobs, run, progress };
}

const AREA = { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" };
const pickStep = {
  instruction: "Watch the map, pick any aircraft that is leaving Changi, select it so its details are shown, and tell the chat its flight number or callsign",
  done_when: "an aircraft is selected on the map and its callsign is in the chat",
  way_hint: { skill: "command:Aircraft in area", inputs: AREA },
};

test("R176: a current answer does the pick: shown on the app screen with the app's show command at the pick's lat/lon, callsign posted, no agent turn", async () => {
  const app = fakeApp({ rows: () => [row("76cd71", "SIA5", `2026-12-07T${hms(T0 - 20_000)}Z`)] });
  const r = rig(app);
  await r.run([pickStep]);
  const show = app.calls.find((c) => c.tool === "show_in_app");
  assert.ok(show, `the pick is put on the screen: ${JSON.stringify(app.calls)}`);
  const area = show.args["area"] as Record<string, unknown>;
  assert.equal(area["lat"], 1.3712);
  assert.equal(area["lon"], 103.9921);
  const said = r.progress().join("\n");
  assert.match(said, /SIA5/);
  assert.match(said, /shown on the app screen \(ran "Show in app"\)/);
  assert.equal(r.turns.length, 0, "nothing left to the agent");
  const res = JSON.parse(r.blobs.at(-1)!) as { step_results: Array<{ way: string; confirmed: boolean }> };
  assert.equal(res.step_results[0]!.way, "direct");
  assert.equal(res.step_results[0]!.confirmed, true);
});

test("R176: an answer still old after one more look: never a silent pick; the agent gets the age, the app's commands and the freshest-source rule", async () => {
  const app = fakeApp({ rows: () => [row("7c6b2d", "QFA2", "2026-12-07T12:32:59Z", -0.213, 105.8257)] });
  const r = rig(app);
  await r.run([pickStep]);
  assert.equal(app.calls.filter((c) => c.tool === "aircraft_in_area").length, 2, "one look and one more (R166)");
  assert.equal(app.calls.filter((c) => c.tool === "show_in_app").length, 0, "an old pick is never shown");
  assert.ok(r.turns.length >= 1);
  const told = r.turns[0]!.text;
  assert.match(told, /12:32Z, over 7 hours old/);
  assert.match(told, /not current/);
  assert.match(told, /app_op/, "the agent is told it can run the app's commands");
  assert.match(told, /map or canvas/, "and what to do when the screen has no text for the items");
  assert.match(told, /freshest/);
  assert.match(told, /how old/);
  assert.doesNotMatch(told, /QFA2/, "the old pick is never handed over");
  assert.doesNotMatch(r.progress().join("\n"), /QFA2/, "nor posted");
});

test("R176: the step prompt says how to run an app command (app_op, reads without asking) and to show a pick with the app's show command", async () => {
  const lines = skillPromptLines([
    { name: "Aircraft in area", goal: "Lists the aircraft inside an area", inputs: ["area"], command: true },
    { name: "Show in gods eye view", goal: "Flies the map to a place", inputs: ["area"], command: true },
    { name: "Turn on Live Flights", goal: "the live flights layer is on" },
  ]).join("\n");
  assert.match(lines, /app_op/);
  assert.match(lines, /only reads? runs? without asking/i);
  assert.match(lines, /owner/);
  assert.match(lines, /"Show in gods eye view"/, "the show command is named for showing a pick");
  assert.match(lines, /map or canvas/);
  assert.match(lines, /how old/);
  const plain = skillPromptLines([{ name: "Turn on Live Flights", goal: "the live flights layer is on" }]).join("\n");
  assert.doesNotMatch(plain, /app_op/, "no command lines for an app with no commands");
});

test("R176: a pick step with no way still reaches the agent with the command lines (run-1 step 4 shape)", async () => {
  const app = fakeApp({ rows: () => [] });
  const r = rig(app, async () => [
    { name: "Aircraft in area", goal: "Lists the aircraft inside an area", inputs: ["area"], command: true },
    { name: "Show in gods eye view", goal: "Flies the map to a place", inputs: ["area"], command: true },
  ]);
  await r.run([{ instruction: pickStep.instruction, done_when: pickStep.done_when }]);
  assert.ok(r.turns.length >= 1);
  assert.match(r.turns[0]!.text, /app_op/);
  assert.match(r.turns[0]!.text, /"Show in gods eye view"/);
});
