// R184 red-first: the three proofs of Chief Engineer retro review t_b5a40ce0, copied as written against v1.0.19 (CHANGELOG R184).
// Review t_b5a40ce0 (ChiefEngineer, retro review of R172-R179): proof tests. Each test states the OWNER RULE as written in
// CHANGELOG R179 ("the step is confirmed by the current answer naming it plus the show call working"; "shows it with the show
// command"; "no typing into the app's ask box"). A failing test here = the shipped v1.0.19 code does not meet that rule.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { specsOf } from "../runner/steps.ts";
import { lenientVerdict, pickShown } from "../runner/step_check.ts";
import { createCommandWay, picksOne, viewNamesRow, type CommandPorts, type CommandTool } from "./command_step.ts";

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

// ---- R184 fix: what DOES confirm a pick, and what still does not ---------------------------------------------------------------------

test("R184: the pick is shown with the show command for the picked row (its link opened, the area view not), and only then confirmed", async () => {
  const a = appWithShow(areaAnswer);
  const res = await a.cmd.direct({ pane_id: "p", step: pickStep, show: true });
  assert.deepEqual(a.calls, ["aircraft_in_area", "show_in_gev"]);
  assert.deepEqual(a.opened, [`${APP}/#v=2&lat=1.4079&lon=104.0178&sel=76d101`], "the show link, never the answer's area camera");
  assert.equal(res.picked, "TGW684");
  assert.ok(res.confirmed && /shown on the app screen \(ran "Show in gods eye view"\)/.test(res.confirmed), JSON.stringify(res));
});

test("R184: a view link of the answer that names the picked row opens and confirms it; the area camera alone never does", async () => {
  const opened: string[] = [];
  const sel = `${APP}/#v=2&lat=1.4079&lon=104.0178&sel=76d101`;
  const answer = { ...areaAnswer, data: { ...areaAnswer.data, view: { ...areaAnswer.data.view, url: sel } } };
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: { area: { lat: 0, lon: 0, radius_km: 10 } }, kind: "read" }] };
  const tool: CommandTool = { title: "Aircraft in area", way, client: { origin: APP, call: async () => ({ ok: true, data: answer }) } as unknown as CommandTool["client"] };
  const res = await createCommandWay({ find: async () => tool, now: NOW, show: async (_p, url) => void opened.push(url) }).direct({ pane_id: "p", step: pickStep, show: true });
  assert.deepEqual(opened, [sel]);
  assert.ok(res.confirmed, JSON.stringify(res));
  assert.equal(viewNamesRow(sel, { id: "76d101", callsign: "TGW684" }), true);
  assert.equal(viewNamesRow(VIEW, { id: "76d101", callsign: "TGW684" }), false, "the area camera names no aircraft");
  assert.equal(viewNamesRow(VIEW, { id: 3500 }), false, "a short number is never taken from the camera's digits");
});

test("R184: with no show command the area view still opens for the owner, but the pick is NOT confirmed (normal not-confirmed path)", async () => {
  const opened: string[] = [];
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: { area: { lat: 0, lon: 0, radius_km: 10 } }, kind: "read" }] };
  const tool: CommandTool = { title: "Aircraft in area", way, client: { origin: APP, call: async () => ({ ok: true, data: areaAnswer }) } as unknown as CommandTool["client"] };
  const res = await createCommandWay({ find: async () => tool, now: NOW, show: async (_p, url) => void opened.push(url) }).direct({ pane_id: "p", step: pickStep, show: true });
  assert.deepEqual(opened, [VIEW]);
  assert.equal(res.status, "done");
  assert.equal(res.confirmed, undefined, JSON.stringify(res));
  assert.equal(res.picked, "TGW684");
  assert.match(res.message, /area view only, TGW684 itself not shown on the app screen/);
});

test("R184: a pick step is told by its words; a step that only lists or reads is not one", () => {
  assert.equal(picksOne(pickStep), true);
  assert.equal(picksOne({ instruction: "Find an aircraft leaving Changi", done_when: "one is chosen" }), false);
  assert.equal(picksOne({}), false);
});

test("R184: pickShown counts a heading, or a text line inside the details panel under it; never the AI chat, a results list, or a line after a control", () => {
  const step = { instruction: "Pick any one aircraft leaving Changi and select it", goal: "", done_when: "One aircraft is selected" };
  const said = "overlord: selected SIA934 on the map.\n\nStep done: yes";
  assert.match(pickShown(step, said, ['title "SIA934"', 'panel "Singapore Airlines"']), /title "SIA934"/);
  assert.match(pickShown(step, said, ['button "Close"', 'title "DETAILS"', 'panel "Singapore Airlines · Airliner"', 'panel "Flight SIA934 to DPS"']), /panel "Flight SIA934 to DPS"/);
  assert.equal(pickShown(step, said, ['title "AI chat"', 'panel "Departing now: SIA934 Singapore Airlines"']), "", "the app's AI-chat answer");
  assert.equal(pickShown(step, said, ['title "Flights within 250 km"', 'panel "SIA934 46 km"']), "", "a nearby list");
  assert.equal(pickShown(step, said, ['title "DETAILS"', 'button "Open AI chat"', 'panel "Departing now: SIA934 Singapore Airlines"']), "", "a control between: not that panel");
  assert.equal(pickShown(step, said, ['panel "Departing now: SIA934 Singapore Airlines"']), "", "no heading above it");
});
