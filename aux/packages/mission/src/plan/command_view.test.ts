// v1.0.11 Changi: a command step's answer is SHOWN in the owner's tab. The app's own answer names the view that shows it (its address with
// the place, the layers and what is followed); the command way opens that address in the pane. The chat line also says how many the
// answer listed and where/when its data is from.
// R165 (Cheng 7 Dec: nothing on the app screen while a step ran "Aircraft in area" / "Get aircraft track" in the background): the view
// opens whenever the answer names one (not only in an attached tab or on a step about showing); an answer with no view address is shown
// with the app's own show command when it has one (a learned read command such as "Show in gods eye view" whose inputs the answer
// fills: the aircraft's lat and lon); otherwise the line says it ran in the background. The line says which.
// Fake app answers and a fake show port; the command way and the mission runner are the real ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { createMissionRunner } from "../runner/run.ts";
import { specsOf, type StepPort } from "../runner/steps.ts";
import type { MissionAgentPort } from "../runner/types.ts";
import { createCommandWay, viewAddress, type CommandPorts, type CommandTool } from "./command_step.ts";

const APP = "http://app.test:42003";
const VIEW = `${APP}/#v=2&lat=1.3500&lon=103.9900&alt=54545&l=f`;

/** The answer shape of an area command: a summary, and data with the rows, a suggested view and the snapshot's source and time. */
const areaAnswer = {
  summary: "3 aircraft in Singapore Changi Airport.",
  data: {
    view: { camera: { lat: 1.35, lon: 103.99 }, layers: ["flights"], url: VIEW },
    rows: [
      { id: "aaa111", callsign: "PARKED1", lat: 1.359, lon: 103.989, altitude_m: 0, on_ground: true, vertical_rate_mps: 0, url: `${APP}/#row=1` },
      { id: "76d101", callsign: "TGW684", lat: 1.4079, lon: 104.0178, altitude_m: 853, on_ground: false, vertical_rate_mps: 9 },
      { id: "bbb222", callsign: "CRUISE9", lat: 1.5, lon: 104.2, altitude_m: 11000, on_ground: false, vertical_rate_mps: 0 },
    ],
    source: "OpenSky Network",
    observed_at: "2026-12-06T08:56:12.000Z",
  },
};

function app(answer: unknown) {
  const shown: Array<{ pane: string; url: string }> = [];
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_in_area", args: { area: { lat: 0, lon: 0, radius_km: 10 } }, kind: "read" }] };
  const tool: CommandTool = { title: "Aircraft in area", way, client: { origin: APP, call: async (_w: unknown, _s: ToolStep) => ({ ok: true, data: answer }) } as CommandTool["client"] };
  const cmd = createCommandWay({ find: async () => tool, now: () => Date.parse("2026-12-06T09:00:00Z"), show: async (pane, url) => void shown.push({ pane, url }) });
  return { cmd, shown };
}

const pickStep = specsOf({
  instruction: "x",
  steps_meta: [{ instruction: "Run the Aircraft in area command for Singapore Changi Airport and pick one that is climbing", done_when: "x", way_hint: { skill: "command:Aircraft in area", inputs: { "area.place": "Changi", pick: "on_ground=false; vertical_rate_mps>0; lowest altitude_m" } } }],
})[0]!;

test("viewAddress: the answer's own view link first, never a record's link, another site's address or a bare page", () => {
  assert.equal(viewAddress(areaAnswer, "", APP), VIEW);
  assert.equal(viewAddress({ data: { url: "http://elsewhere.test/#lat=1" } }, "", APP), undefined, "another site");
  assert.equal(viewAddress({ data: { url: `${APP}/` } }, "", APP), undefined, "no view in it");
  assert.equal(viewAddress({ data: { rows: [{ url: `${APP}/#row=1` }] } }, "", APP), undefined, "a record's own link is not the answer's");
  assert.equal(viewAddress("Open 30 km around 1.350, 103.990 in the app: " + VIEW + ".", "Open 30 km around 1.350, 103.990 in the app: " + VIEW + ".", APP), VIEW, "an address in the answer's words");
  assert.equal(viewAddress(areaAnswer, "", undefined), undefined);
});

test("the owner watches the tab: the command's answer is opened there, and the line has the count, source and time", async () => {
  const { cmd, shown } = app(areaAnswer);
  const res = await cmd.direct({ pane_id: "ext-1", step: pickStep, show: true });
  assert.equal(res.status, "done");
  assert.deepEqual(shown, [{ pane: "ext-1", url: VIEW }]);
  // R184: the answer's AREA view is opened for the owner, but it does not show the pick: the pick is NOT confirmed (no show command here)
  assert.match(res.message, /^"Aircraft in area" answered: TGW684 position 1\.4079, 104\.0178, altitude 853 m, climbing.*\(1 of 3; source OpenSky Network, at 08:56:12Z\); opened the answer's area view only, TGW684 itself not shown on the app screen \(ran in the background\)$/);
  assert.equal(res.confirmed, undefined);
  assert.equal(res.picked, "TGW684");
});

test("R165: the view opens whenever the answer names one (any pane, any step), unless the caller says show: false", async () => {
  const a = app(areaAnswer);
  const res = await a.cmd.direct({ pane_id: "p", step: pickStep });
  assert.deepEqual(a.shown, [{ pane: "p", url: VIEW }], "not attached and not a showing step: still shown");
  assert.match(res.message, /opened the answer's area view only, TGW684 itself not shown on the app screen \(ran in the background\)$/);
  // a step that only lists (no pick words): the area view is the answer shown, and the answer is the step's evidence
  const listStep = specsOf({ instruction: "x", steps_meta: [{ instruction: "Run the Aircraft in area command for Singapore Changi Airport", done_when: "x", way_hint: { skill: "command:Aircraft in area", inputs: { "area.place": "Changi" } } }] })[0]!;
  const l = app(areaAnswer);
  const listed = await l.cmd.direct({ pane_id: "p", step: listStep });
  assert.deepEqual(l.shown, [{ pane: "p", url: VIEW }]);
  assert.match(listed.message, /; shown on the app screen$/);
  assert.equal(listed.confirmed, listed.message);
  const off = app(areaAnswer);
  const quiet = await off.cmd.direct({ pane_id: "p", step: pickStep, show: false });
  assert.deepEqual(off.shown, [], "show: false keeps the view as it is");
  assert.doesNotMatch(quiet.message, /shown on the app screen/);
  const showStep = specsOf({ instruction: "x", steps_meta: [{ instruction: "Put Singapore Changi Airport in view in the app", done_when: "x", way_hint: "command:Show in the app" }] })[0]!;
  const b = app(`Open 30 km around 1.350, 103.990 in the app: ${VIEW}`);
  const res2 = await b.cmd.direct({ pane_id: "p", step: showStep });
  assert.deepEqual(b.shown.map((s) => s.url), [VIEW]);
  assert.match(res2.message, /shown on the app screen$/);
});

/** An answer with no view address: rows with positions only (the shape of a track or a list of aircraft). */
const bareAnswer = { summary: "3 aircraft", data: { rows: [{ id: "76d101", callsign: "TGW684", lat: 1.4079, lon: 104.0178, altitude_m: 853, on_ground: false, vertical_rate_mps: 9 }] } };

function appWithShowCommand(answer: unknown, show: { kind: "read" | "change"; title?: string; args?: Record<string, unknown> } | null) {
  const calls: Array<{ tool: string; args: unknown }> = [];
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "aircraft_track", args: { area: { lat: 0, lon: 0, radius_km: 10 } }, kind: "read" }] };
  const tool: CommandTool = { title: "Get aircraft track", way, client: { origin: APP, call: async (_w: unknown, st: ToolStep) => (calls.push({ tool: st.tool, args: st.args }), { ok: true, data: answer }) } as CommandTool["client"] };
  const showWay: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "set_view", args: show?.args ?? { lat: 0, lon: 0, zoom: 12 }, kind: show?.kind ?? "read" }] };
  const showTool: CommandTool = { title: show?.title ?? "Show in gods eye view", way: showWay, client: { origin: APP, call: async (_w: unknown, st: ToolStep) => (calls.push({ tool: st.tool, args: st.args }), { ok: true, data: { ok: true } }) } as CommandTool["client"] };
  const asked: string[] = [];
  const ports: CommandPorts = {
    find: async () => tool,
    show: async () => undefined,
    ...(show ? { showTool: async (_pane: string, not: string) => (asked.push(not), showTool) } : {}),
  };
  return { cmd: createCommandWay(ports), calls, asked };
}

test("R165: an answer with no view address is shown with the app's own show command, fed from the answer; the line says so", async () => {
  const a = appWithShowCommand(bareAnswer, { kind: "read" });
  const res = await a.cmd.direct({ pane_id: "p", step: pickStep });
  assert.equal(res.status, "done");
  assert.deepEqual(a.asked, ["Get aircraft track"], "the show command is looked for, never the command just run");
  assert.deepEqual(a.calls.map((c) => c.tool), ["aircraft_track", "set_view"]);
  assert.deepEqual(a.calls[1]!.args, { lat: 1.4079, lon: 104.0178, zoom: 12 }, "the answer's position moves the view; what the answer does not give keeps the learned value");
  assert.match(res.message, /; shown on the app screen \(ran "Show in gods eye view"\)$/);
});

test("R165: a show command that changes something is never run for a view; nothing to show with says it ran in the background", async () => {
  const w = appWithShowCommand(bareAnswer, { kind: "change" });
  const res = await w.cmd.direct({ pane_id: "p", step: pickStep });
  assert.deepEqual(w.calls.map((c) => c.tool), ["aircraft_track"], "a change is not a way to move the view");
  assert.match(res.message, /; ran in the background, nothing shown on the app screen$/);
  const none = appWithShowCommand(bareAnswer, null);
  const res2 = await none.cmd.direct({ pane_id: "p", step: pickStep });
  assert.match(res2.message, /; ran in the background, nothing shown on the app screen$/);
  // an answer that holds nothing the show command takes (no position) is not shown by guessing
  const noPos = appWithShowCommand({ summary: "x", data: { rows: [{ id: "a1", callsign: "TGW684", altitude_m: 100, on_ground: false, vertical_rate_mps: 3 }] } }, { kind: "read" });
  const res3 = await noPos.cmd.direct({ pane_id: "p", step: pickStep });
  assert.deepEqual(noPos.calls.map((c) => c.tool), ["aircraft_track"]);
  assert.match(res3.message, /ran in the background/);
});

test("a view that cannot be opened still answers, and says so", async () => {
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "t", args: {}, kind: "read" }] };
  const tool: CommandTool = { title: "Aircraft in area", way, client: { origin: APP, call: async () => ({ ok: true, data: areaAnswer }) } as unknown as CommandTool["client"] };
  const cmd = createCommandWay({ find: async () => tool, now: () => Date.parse("2026-12-06T09:00:00Z"), show: async () => { throw new Error("pane is closed"); } });
  const res = await cmd.direct({ pane_id: "p", step: pickStep, show: true });
  assert.equal(res.status, "done");
  assert.match(res.message, /could not show it on the app screen \(pane is closed\)$/);
});

test("R165: the runner asks the command way to show answers in every pane, the owner's attached tab or not", async () => {
  const asked: Array<boolean | undefined> = [];
  for (const attached of [true, false]) {
    const steps: StepPort = { look: async () => [], direct: async (p) => (asked.push(p.show), { status: "done", message: "m", confirmed: '"Aircraft in area" answered: TGW684' }) };
    const agent: MissionAgentPort = { runTurn: async () => ({ stop_reason: "end", text: "x" }) };
    const sender: minion.FleetSender = { send: async () => undefined };
    const mr = createMissionRunner({ stepPauseMs: 0, host: { open: async () => ({ pane_id: "ext-1", ...(attached ? { attached: true } : {}) }), close: async () => undefined, closeMission: async () => [] }, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender, steps });
    const runner = new minion.TaskRunner({ sender: mr.sender(sender), agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }), defaultAgent: "m1", storeResult: mr.storeResult(async () => "sha256:plain"), scheduleEvery: () => () => undefined });
    mr.install(runner);
    await runner.assign({ task_id: `t-${attached}`, run_id: "r", mission_id: `mis-${attached}`, app_id: "a", app: { app_id: "a", source: "web", origin: APP, name: "Map" }, body: JSON.stringify({ app_origin: APP, instruction: "x", steps_meta: [{ instruction: "Find a climbing aircraft", done_when: "x", way_hint: "command:Aircraft in area" }] }) } as never);
    await runner.idle();
  }
  assert.deepEqual(asked, [true, true]);
});
