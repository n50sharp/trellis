// R173 (Kheira; CHANGELOG R173): Changi run 3 (docs/e2e-ryzen/2026-12-08/M1-chat-v115-run3.txt, 11:50): the find step ran "Aircraft in area", which
// answered "but its data is from 12:32Z, over 5 hours old, so it is not current: QFA2 position ..." and the step was DONE with that pick while the
// screen showed a live feed. Now: a command answer that is not current never finishes its step and its pick is never kept or posted; the agent is
// handed the step with a note to pick from the live map on screen. A track command that answers old, or has no pick to follow, hands the aircraft
// to the agent on screen for the rest of the watch. Real mission runner, real command way; a fake app (commands) and a fake agent at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createCommandWay, type CommandTool } from "../plan/command_step.ts";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { createMissionRunner } from "./run.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

const origin = "http://app.test:4173";
const T0 = Date.parse("2026-12-08T17:45:00Z");
const hms = (ms: number): string => new Date(ms).toISOString().slice(11, 19);

type Row = Record<string, unknown>;
function fakeApp(o: { rows: () => Row[]; track?: () => Row[] }) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const call = async (_way: unknown, step: ToolStep) => {
    calls.push({ tool: step.tool, args: step.args });
    if (step.tool === "aircraft_in_area") return { ok: true, data: { summary: "aircraft in the circle", data: { rows: o.rows() } } };
    if (step.tool === "get_aircraft_track") return { ok: true, data: { icao24: step.args["icao24"], points: (o.track ?? (() => []))() } };
    return { ok: true, data: {} };
  };
  const way = (tool: string, args: Record<string, unknown>): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args, kind: "read" }] });
  const skills: Record<string, ToolWay> = {
    "Aircraft in area": way("aircraft_in_area", { area: { lat: 25, lon: 121, radius_km: 100 } }),
    "Get aircraft track": way("get_aircraft_track", { icao24: "00dead" }),
  };
  const find = async (_pane: string, name: string): Promise<CommandTool | undefined> => (skills[name] ? { title: name, way: skills[name]!, client: { origin, call } } : undefined);
  return { calls, find };
}
const row = (id: string, callsign: string, time: string): Row => ({ id, callsign, lat: 1.36, lon: 104.0, altitude_m: 500, on_ground: false, vertical_rate_mps: 5, time });

function rig(app: ReturnType<typeof fakeApp>) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: MissionTurnRequest[] = [];
  const blobs: string[] = [];
  const clock = { now: T0 };
  const sender: minion.FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload }) };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req);
      // a watch check reads the page; a step turn works the step on the screen
      if (/You are watching/.test(req.text)) return { stop_reason: "end", text: `{"readable":true,"target":"SIA5","detail":"position 1.4021, 103.9800, altitude 640 m, at ${hms(clock.now - 4000)}Z"}` };
      return { stop_reason: "end", text: "I clicked SIA5 on the live map; the app's panel shows SIA5 selected. Step done: yes" };
    },
  };
  const way = createCommandWay({ find: app.find, now: () => clock.now });
  const steps: StepPort = { look: async () => ['aircraft panel "SIA5 selected"'], direct: way.direct, watchCommand: way.watch, watchRefresh: way.refresh };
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
const findStep = { instruction: "Find an aircraft that is leaving Changi Airport and select it on the map", done_when: "an aircraft is selected on the map", way_hint: { skill: "command:Aircraft in area", inputs: { ...AREA, pick: "on_ground=false; lowest altitude_m" } } };
const trackStep = { instruction: "Follow that same aircraft for one minute", kind: "watch", every_s: 30, for_min: 1, done_when: "x", way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@id" } } };

test("R173: a find step whose command answers 5-hour-old data is NOT done by it: the agent gets the step on screen, with the age, and QFA2 is never posted", async () => {
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", "2026-12-08T12:32:59Z")] });
  const r = rig(app);
  await r.run([findStep]);
  assert.equal(app.calls.filter((c) => c.tool === "aircraft_in_area").length, 2, "one look, one more look for fresh data (R166), no more");
  assert.ok(r.turns.length >= 1, "the agent is handed the step");
  assert.match(r.turns[0]!.text, /over 5 hours old/);
  assert.match(r.turns[0]!.text, /pick from the live map on screen/);
  assert.doesNotMatch(r.turns[0]!.text, /QFA2/, "the old pick is never given to the agent");
  const said = r.progress().join("\n");
  assert.match(said, /not current/);
  assert.doesNotMatch(said, /QFA2/, "the stale pick is never posted");
  assert.doesNotMatch(r.blobs.join("\n"), /QFA2/, "nor kept in the result");
  const res = JSON.parse(r.blobs.at(-1)!) as { step_results: Array<{ way: string }> };
  assert.equal(res.step_results[0]!.way, "agent", "the step was done on screen, not by the command");
});

test("R173: after a stale find, the track step follows the aircraft on screen: the track command is never called with the old pick", async () => {
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", "2026-12-08T12:32:59Z")] });
  const r = rig(app);
  await r.run([findStep, trackStep]);
  assert.equal(app.calls.filter((c) => c.tool === "get_aircraft_track").length, 0, "no track call for an aircraft nobody picked");
  const checks = r.progress().filter((t) => /^Check \d+/.test(t));
  assert.ok(checks.length >= 2, `the watch ran, got ${checks.length}`);
  for (const l of checks) {
    assert.match(l, /SIA5/);
    assert.doesNotMatch(l, /QFA2|not current/);
  }
});

test("R173: a track command that answers old data hands the aircraft to the agent on screen for the rest of the watch", async () => {
  const app = fakeApp({
    rows: () => [row("sia5id", "SIA5", `2026-12-08T${hms(T0 - 5000)}Z`)],
    track: () => [{ time: "2026-12-08T12:57:37Z", lat: -0.213, lon: 105.8257, altitude_m: 8534 }],
  });
  const r = rig(app);
  await r.run([{ ...findStep, instruction: "Find an aircraft leaving Changi" }, { ...trackStep, for_min: 2 }]);
  assert.equal(app.calls.filter((c) => c.tool === "get_aircraft_track").length, 1, "the old answer is read once, then the screen is followed");
  const checks = r.progress().filter((t) => /^Check \d+/.test(t));
  assert.ok(checks.length >= 4);
  assert.match(checks[0]!, /not current/);
  for (const l of checks.slice(1)) {
    assert.match(l, /SIA5/);
    assert.doesNotMatch(l, /not current|following.*8534/);
  }
  assert.ok(r.turns.some((t) => /app's own panel/.test(t.text) && /You are watching/.test(t.text)), "the agent is told to read the position from the app's panel");
});
