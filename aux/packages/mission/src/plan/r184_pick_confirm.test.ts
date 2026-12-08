// R184 red-first: the three proofs of Chief Engineer retro review t_b5a40ce0, copied as written against v1.0.19 (CHANGELOG R184).
// Review t_b5a40ce0 (ChiefEngineer, retro review of R172-R179): proof tests. Each test states the OWNER RULE as written in
// CHANGELOG R179 ("the step is confirmed by the current answer naming it plus the show call working"; "shows it with the show
// command"; "no typing into the app's ask box"). A failing test here = the shipped v1.0.19 code does not meet that rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { specsOf } from "../runner/steps.ts";
import { lenientVerdict } from "../runner/step_check.ts";
import { createCommandWay, type CommandPorts, type CommandTool } from "./command_step.ts";

const APP = "http://app.test:42003";
const VIEW = `${APP}/#v=2&lat=1.3500&lon=103.9900&alt=54545&l=f`;
const NOW = () => Date.parse("2026-12-06T09:00:00Z");

/** God's Eye View's "Aircraft in area" answer shape: rows with positions, AND the answer's own AREA view link. */
const areaAnswer = {
  summary: "2 aircraft in Singapore Changi Airport.",
  data: {
    view: { camera: { lat: 1.35, lon: 103.99 }, layers: ["flights"], url: VIEW },
    rows: [
      { id: "76d101", callsign: "TGW684", lat: 1.4079, lon: 104.0178, altitude_m: 853, on_ground: false, vertical_rate_mps: 9 },
      { id: "bbb222", callsign: "CRUISE9", lat: 1.5, lon: 104.2, altitude_m: 11000, on_ground: false, vertical_rate_mps: 0 },
    ],
    source: "OpenSky Network",
    observed_at: "2026-12-06T08:59:30.000Z",
  },
};
/** The same list with no positions (nothing the show command can take). */
const noPosAnswer = { summary: "1 aircraft", data: { rows: [{ id: "76d101", callsign: "TGW684", altitude_m: 853, on_ground: false, vertical_rate_mps: 9 }], observed_at: "2026-12-06T08:59:30.000Z" } };

function appWithShow(answer: unknown) {
  const calls: string[] = [];
  const opened: string[] = [];
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: { area: { lat: 0, lon: 0, radius_km: 10 } }, kind: "read" }] };
  const tool: CommandTool = { title: "Aircraft in area", way, client: { origin: APP, call: async (_w: unknown, st: ToolStep) => (calls.push(st.tool), { ok: true, data: answer }) } as CommandTool["client"] };
  const showWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "show_in_gev", args: { lat: 0, lon: 0, zoom: 12 }, kind: "read" }] };
  const showTool: CommandTool = { title: "Show in gods eye view", way: showWay, client: { origin: APP, call: async (_w: unknown, st: ToolStep) => (calls.push(st.tool), { ok: true, data: { url: `${APP}/#v=2&lat=1.4079&lon=104.0178&sel=76d101` } }) } as CommandTool["client"] };
  const ports: CommandPorts = { find: async () => tool, now: NOW, show: async (_p, url) => void opened.push(url), showTool: async () => showTool };
  return { cmd: createCommandWay(ports), calls, opened };
}

// the R179 planner's way for a pick step (owner_style.ts ownerPickWay): the list command with the plan's place
const pickStep = specsOf({
  instruction: "x",
  steps_meta: [{ instruction: "Pick any one aircraft leaving Changi and select it on the map", done_when: "One departing aircraft is selected", way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" } } }],
})[0]!;

test("PROOF 1 (owner R179: the pick is shown WITH THE SHOW COMMAND): an answer that carries its own area view link never runs the show command, yet the step is confirmed", async () => {
  const a = appWithShow(areaAnswer);
  const res = await a.cmd.direct({ pane_id: "p", step: pickStep, show: true });
  assert.equal(res.status, "done");
  // what shipped: the AREA view (no selection) is opened and the step carries `confirmed`
  assert.ok(a.calls.includes("show_in_gev"), `show command never ran; calls=${JSON.stringify(a.calls)} opened=${JSON.stringify(a.opened)} confirmed=${JSON.stringify(res.confirmed)}`);
});

test("PROOF 2 (owner R179: confirmed by the current answer naming it PLUS the show call working): nothing shown, still confirmed", async () => {
  const a = appWithShow(noPosAnswer);
  const res = await a.cmd.direct({ pane_id: "p", step: pickStep, show: true });
  assert.equal(res.status, "done");
  assert.match(res.message, /ran in the background, nothing shown on the app screen/);
  assert.equal(res.confirmed, undefined, `confirmed although no show call ran: ${JSON.stringify(res)}`);
});

test("PROOF 3 (owner R179: no typing into the app's ask box to pick): the app's AI-chat answer text confirms a select step", () => {
  const step = { instruction: "Pick any one aircraft leaving Changi and select it so its details are shown", goal: "Pick any one aircraft leaving Changi and select it so its details are shown", done_when: "One departing aircraft is selected and its details are on screen" };
  const said = "overlord: I asked the app's assistant and picked SIA934 (Singapore Airlines, SIN to DPS) from its answer.\n\nStep done: yes";
  // the look's rows: controls, and the app's AI chat reply as plain page text (positions.ts panelLines -> `panel "..."`)
  const page = [
    'page "God\'s Eye View"',
    'button "Open AI chat"',
    'combobox "Search places, layers and things on the map, or ask GEV"',
    'panel "Departing Changi now: SIA934 Singapore Airlines to Denpasar-Bali, SQ7 to London"',
  ];
  const v = lenientVerdict({ step, page, said, readable: true, typed: ["list aircraft departing Changi airport now"] });
  assert.equal(v.accept, false, `a chat answer naming it is not a selection: ${JSON.stringify(v)}`);
});
