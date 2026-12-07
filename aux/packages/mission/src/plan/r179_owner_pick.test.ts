// R179 (owner, 8 Dec 07:25, verbatim: "For picking use context which will produce the live flights callsign name, just choose one and select or
// track that callsign"). Changi run on Ryzen v1.0.18 (mission m-01M99BJF6N6YAW0K079TM9BJ2J, planner journal): step 4 "Watch the live map, pick
// any one aircraft that is leaving Changi ..." had way {kind: "agent"}: the agent clicked a map pixel and typed into the app's ask box, and the
// step was refused three times. Now the plan's find/pick/select step runs the app's read command that lists the live aircraft (the runner picks
// one current callsign, shows it with the app's show command, posts it) and the follow step reads that same aircraft with the app's track command.
// Also: the runner's show command opens the view link it answers (before, only the agent's call did), a show link only changes the view of the
// app already open (its layers kept, Ryzen node.db addresses), and an argument the command does not take is left out with a note ("lat2").
// The planner's own checks (parsePlanReply), the real command way and command host; fake app tools at the edge. GEV is named only here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, planningPrompt, type PlanStep } from "./turn.ts";
import { commandArgs, createCommandWay, viewOnlyAddress, type CommandTool } from "./command_step.ts";
import { commandOps, type CommandSkillView } from "./command_ops.ts";
import { specsOf } from "../runner/steps.ts";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";

const APP = "http://127.0.0.1:42003";
const cmd = (name: string, tool: string, inputs: string[], goal: string): AbilitySkill => ({ name, inputs: [], goal, status: "working", command: { tool, inputs, reads_only: true, answers: ["id"] } });
const AREA_IN = ["area.lat", "area.lon", "area.radius_km"];
/** The app's commands as the Ryzen step prompt listed them (8 Dec 07:04). */
const RYZEN: AbilitySkill[] = [
  cmd("Aircraft in area", "aircraft_in_area", AREA_IN, "Aircraft in area (command)"),
  cmd("Find cctv cameras", "find_cctv_cameras", AREA_IN, "Find cctv cameras (command)"),
  cmd("Get aircraft info", "get_aircraft_info", ["icao24"], "Get aircraft info (command)"),
  cmd("Get aircraft track", "get_aircraft_track", ["icao24"], "Get aircraft track (command)"),
  cmd("Satellites overhead", "satellites_overhead", ["location"], "Satellites overhead (command)"),
  cmd("Show in gods eye view", "show_in_gods_eye_view", AREA_IN, "Show in gods eye view (command)"),
];
const OBJECTIVE = "Open God's Eye View, put Changi in view, turn live flights on, pick one aircraft leaving Changi and follow it for ten minutes.";
function missions(): MissionsPort {
  const m: MissionRecord = { mission_id: "m-1", text: "Changi mission e2e", objective: OBJECTIVE, success_criteria: ["an aircraft leaving Changi is followed"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  return { get: () => ({ mission: { ...m }, tasks: [] }), async transition() {}, async record() {} } as never;
}
const status = async () => ({ nodes: [{ node_id: "n_loc", name: "n-local", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const ctxOf = (skills: AbilitySkill[]): Promise<PlanContext> =>
  missionPlan({ missions: missions(), fleetStatus: status, log: () => {}, appAbilities: collectAppAbilities(async () => ({ skills })) } as never, { mission_id: "m-1" });
const on = { assignee: "minion:n_loc", app_origin: APP, criterion_refs: [1] };
/** The approved plan of the v1.0.18 run (planner journal), as the planner answered it: no way on any step. */
const RUN_STEPS = [
  { ...on, instruction: "Open God's Eye View on NGOM-RYZEN5800X, clear its first-run welcome screen and say in the chat that the map is ready" },
  { ...on, instruction: "Put Singapore Changi Airport in view on the map and read back in the chat that the view is over the airport" },
  { ...on, instruction: "Say in the chat that you are switching live aircraft on, then turn the live flights layer on so aircraft around Changi are drawn on the map" },
  {
    ...on,
    instruction: "Watch the live map, pick any one aircraft that is leaving Changi, select it so its details are shown, and post in the chat its callsign and whatever airline and destination the app gives for it",
    done_when: "One departing aircraft is selected and its details are on screen, and the chat names it.",
    way_hint: "agent",
  },
  { ...on, instruction: "Follow that same aircraft for ten minutes: every 30 seconds read its position, altitude and heading again and post a short chat line with how far it has moved from Changi", kind: "watch", every_s: 30, for_min: 10 },
];
const hintOf = (s: PlanStep): { skill: string; inputs?: Record<string, string> } | undefined => (s.way_hint && typeof s.way_hint === "object" ? (s.way_hint as { skill: string; inputs?: Record<string, string> }) : undefined);
const plan = async (skills: AbilitySkill[], steps: unknown[]): Promise<PlanStep[]> => {
  const p = parsePlanReply(JSON.stringify({ steps }), await ctxOf(skills));
  assert.ok(p.ok, p.ok ? "" : p.error);
  return p.steps;
};

test("R179: the run's pick step runs the app's live list command at Changi; the follow step tracks that same aircraft by its id", async () => {
  const steps = await plan(RYZEN, RUN_STEPS);
  assert.equal(steps.length, 5);
  assert.deepEqual(hintOf(steps[3]!), { skill: "command:Aircraft in area", inputs: { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" } });
  assert.equal(steps[3]!.instruction, RUN_STEPS[3]!.instruction, "the owner's words are kept");
  assert.deepEqual(hintOf(steps[4]!), { skill: "command:Get aircraft track", inputs: {} }, "its id comes from the pick's own record");
  for (const i of [0, 1, 2]) assert.equal(hintOf(steps[i]!)?.skill.startsWith("command:") ?? false, false, `step ${i + 1} gets no data command`);
});

test("R179: without the app's show command, or with a way the planner already named, the step is left as it was", async () => {
  const noShow = await plan(
    RYZEN.filter((k) => k.name !== "Show in gods eye view"),
    RUN_STEPS,
  );
  assert.equal(hintOf(noShow[3]!), undefined, "nothing could put the pick on the screen: the agent works the step");
  assert.equal(hintOf(noShow[4]!), undefined);
  const named = await plan(RYZEN, [RUN_STEPS[1]!, { ...RUN_STEPS[3]!, way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "20" } } }]);
  assert.equal(hintOf(named[1]!)?.inputs?.["area.radius_km"], "20", "the planner's own inputs stay");
  // a pick of a kind no list command lists (no ship command here) is left to the agent
  const ships = await plan(RYZEN, [{ ...on, instruction: "Pick any ship near Changi and select it" }]);
  assert.equal(hintOf(ships[0]!), undefined);
});

test("R179: the planner is told the owner's pick rule first", async () => {
  const prompt = planningPrompt(await ctxOf(RYZEN));
  assert.match(prompt, /The owner's rule for find, pick and select steps \(it comes first\)/);
  assert.match(prompt, /chooses one name from current data/);
  assert.match(prompt, /track or info command/);
  assert.match(prompt, /No clicking on map pixels/);
});

// ---- the runner's pick: the show command's view link is opened, only the view changes ---------------------------------------------------

const ROWS = { summary: "6 aircraft", data: { rows: [{ id: "76b454", callsign: "SIA934", lat: 1.202866, lon: 104.352707, altitude_m: 3277, on_ground: false, vertical_rate_mps: 9.8, time: "2026-12-07T22:58:30Z" }] } };
const SHOW_LINK = "http://127.0.0.1:42003/#v=2&lat=1.2029&lon=104.3527&alt=9091&heading=0&pitch=-90&roll=0";

function runnerApp(o: { showFails?: boolean } = {}) {
  const shown: string[] = [];
  const calls: Array<{ tool: string; args: unknown }> = [];
  const call = async (_w: unknown, st: ToolStep) => {
    calls.push({ tool: st.tool, args: st.args });
    return st.tool === "show_in_gods_eye_view" ? { ok: true, data: { url: SHOW_LINK, view: { camera: { lat: 1.2029, lon: 104.3527 } } } } : { ok: true, data: ROWS };
  };
  const way = (tool: string): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args: { area: { lat: 37.5, lon: -94.9, radius_km: 1000 } }, kind: "read" }] });
  const list: CommandTool = { title: "Aircraft in area", way: way("aircraft_in_area"), client: { origin: APP, call } as CommandTool["client"] };
  const showTool: CommandTool = { title: "Show in gods eye view", way: way("show_in_gods_eye_view"), client: { origin: APP, call } as CommandTool["client"] };
  const c = createCommandWay({
    find: async () => list,
    showTool: async () => showTool,
    show: async (_pane, url) => {
      if (o.showFails) throw new Error("the pane is closed");
      shown.push(url);
    },
    now: () => Date.parse("2026-12-07T22:59:00Z"),
  });
  return { c, shown, calls };
}
const PICK = specsOf({
  instruction: "x",
  steps_meta: [{ instruction: RUN_STEPS[3]!.instruction, done_when: RUN_STEPS[3]!.done_when!, way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" } } }],
})[0]!;

test("R179: the runner's pick shows the callsign with the app's show command AND opens the view link that command answers", async () => {
  const a = runnerApp();
  const r = await a.c.direct({ pane_id: "p", step: PICK, show: true });
  assert.equal(r.status, "done");
  assert.equal(r.picked, "SIA934");
  assert.deepEqual(a.calls.map((x) => x.tool), ["aircraft_in_area", "show_in_gods_eye_view"]);
  assert.deepEqual(a.shown, [SHOW_LINK], "the map really moves to the pick (before: the link was only handed back)");
  assert.ok(r.confirmed && /SIA934/.test(r.confirmed) && /shown on the app screen \(ran "Show in gods eye view"\)/.test(r.confirmed), r.message);
  // a show that fails leaves the pick NOT confirmed (the owner's rule: the current answer names it AND the show call worked)
  const b = runnerApp({ showFails: true });
  const r2 = await b.c.direct({ pane_id: "p", step: PICK, show: true });
  assert.equal(r2.status, "done");
  assert.equal(r2.confirmed, undefined, r2.message);
  assert.match(r2.message, /could not show it on the app screen/);
});

test("R179: a show link changes only the view of the app already open: its layers (l=f, lo=...) stay, the move is hash-only", () => {
  // the pane's address after Live Flights was turned on (Ryzen node.db, 22:59:47Z) and the show link the agent's command answered (23:00:04Z)
  const before = "http://127.0.0.1:42003/#v=2&lat=1.3644&lon=103.9915&alt=54545&heading=0&pitch=-90&roll=0&l=f&lo=f.e.1_k.o.n";
  const link = "http://127.0.0.1:42003/#v=2&lat=1.3566&lon=104.2184&alt=9091&heading=0&pitch=-90&roll=0";
  const got = viewOnlyAddress(before, link);
  assert.equal(got, "http://127.0.0.1:42003/#v=2&lat=1.3566&lon=104.2184&alt=9091&heading=0&pitch=-90&roll=0&l=f&lo=f.e.1_k.o.n");
  assert.equal(new URL(got).pathname + new URL(got).search, new URL(before).pathname + new URL(before).search, "same page: only the hash moves");
  assert.equal(viewOnlyAddress("http://127.0.0.1:42003/", link), link, "no settings yet: the link as it is");
  assert.equal(viewOnlyAddress("http://127.0.0.1:42003/other", link), link, "another page: the link as it is");
  assert.equal(viewOnlyAddress(undefined, link), link);
});

// ---- an argument the command does not take ----------------------------------------------------------------------------------------------

test("R179: 'Aircraft in area' with area={lat, lat2, lon, radius_km} leaves lat2 out and says so, instead of failing", async () => {
  // the run's call at 5:10: area={"lat":1.365,"lat2":1,"lon":103.99,"rad... (the app: "arguments.area has unknown property lat2")
  const learned = { area: { lat: 37.5, lon: -94.9, radius_km: 1000 } };
  const r = commandArgs(learned, { "area.lat": "1.365", "area.lat2": "1", "area.lon": "103.99", "area.radius_km": "30" }, new Map());
  assert.deepEqual(r.args, { area: { lat: 1.365, lon: 103.99, radius_km: 30 } });
  assert.deepEqual(r.dropped, ["area.lat2"]);
  // a place name and an id the plan names the thing by are not "unknown"
  assert.equal(commandArgs(learned, { "area.place": "Changi" }, new Map()).dropped, undefined);
  assert.equal(commandArgs({ callsign: "X", limit: 3 }, { icao24: "76b454" }, new Map()).dropped, undefined);
  // the agent's own call (app_op) through the command host: the app refuses unknown properties, as God's Eye View did
  const APPV = { name: "God's Eye View", origin: APP };
  const skills: CommandSkillView[] = [{ name: "Aircraft in area", goal: "Lists the aircraft inside an area", app: APPV, way: { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: learned, kind: "read" }] } }];
  const host = commandOps({
    commands: async () => skills,
    client: (origin) => ({
      origin,
      call: async (_w: unknown, st: ToolStep) => {
        const area = (st.args as { area?: Record<string, unknown> }).area ?? {};
        const extra = Object.keys(area).find((k) => !["lat", "lon", "radius_km"].includes(k));
        return extra ? { ok: false, error: `arguments.area has unknown property ${extra}` } : { ok: true, data: ROWS };
      },
    }),
    now: () => Date.parse("2026-12-07T22:59:00Z"),
  });
  const res = await host.call({ agentId: "overlord", app: APP, op: "Aircraft in area", args: { area: { lat: 1.365, lat2: 1, lon: 103.99, radius_km: 30 } } });
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.ok(res.ok && /Left out area\.lat2: "Aircraft in area" does not take it/.test(res.tagged.note ?? ""), JSON.stringify(res));
});
