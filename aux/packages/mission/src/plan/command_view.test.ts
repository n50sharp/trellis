// v1.0.11 Changi: a command step's answer is SHOWN in the owner's tab. The app's own answer names the view that shows it (its address with
// the place, the layers and what is followed); the command way opens that address in the pane when the owner watches the tab or the step
// is about showing something. The chat line also says how many the answer listed and where/when its data is from.
// Fake app answers and a fake show port; the command way and the mission runner are the real ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { createMissionRunner } from "../runner/run.ts";
import { specsOf, type StepPort } from "../runner/steps.ts";
import type { MissionAgentPort } from "../runner/types.ts";
import { createCommandWay, viewAddress, type CommandTool } from "./command_step.ts";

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
  assert.match(res.message, /^"Aircraft in area" answered: TGW684 position 1\.4079, 104\.0178, altitude 853 m, climbing.*\(1 of 3; source OpenSky Network, at 08:56:12Z\); shown in the app$/);
});

test("not watched and not a showing step: nothing is opened; a showing step opens its view even then", async () => {
  const a = app(areaAnswer);
  await a.cmd.direct({ pane_id: "p", step: pickStep });
  assert.deepEqual(a.shown, []);
  const showStep = specsOf({ instruction: "x", steps_meta: [{ instruction: "Put Singapore Changi Airport in view in the app", done_when: "x", way_hint: "command:Show in the app" }] })[0]!;
  const b = app(`Open 30 km around 1.350, 103.990 in the app: ${VIEW}`);
  const res = await b.cmd.direct({ pane_id: "p", step: showStep });
  assert.deepEqual(b.shown.map((s) => s.url), [VIEW]);
  assert.match(res.message, /shown in the app$/);
});

test("a view that cannot be opened still answers, and says so", async () => {
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "t", args: {}, kind: "read" }] };
  const tool: CommandTool = { title: "Aircraft in area", way, client: { origin: APP, call: async () => ({ ok: true, data: areaAnswer }) } as unknown as CommandTool["client"] };
  const cmd = createCommandWay({ find: async () => tool, show: async () => { throw new Error("pane is closed"); } });
  const res = await cmd.direct({ pane_id: "p", step: pickStep, show: true });
  assert.equal(res.status, "done");
  assert.match(res.message, /could not show it in the app \(pane is closed\)$/);
});

test("the runner asks the command way to show answers only in the owner's attached tab", async () => {
  const asked: Array<boolean | undefined> = [];
  for (const attached of [true, false]) {
    const steps: StepPort = { look: async () => [], direct: async (p) => (asked.push(p.show), { status: "done", message: "m", confirmed: '"Aircraft in area" answered: TGW684' }) };
    const agent: MissionAgentPort = { runTurn: async () => ({ stop_reason: "end", text: "x" }) };
    const sender: minion.FleetSender = { send: async () => undefined };
    const mr = createMissionRunner({ host: { open: async () => ({ pane_id: "ext-1", ...(attached ? { attached: true } : {}) }), close: async () => undefined, closeMission: async () => [] }, agent, allowOrigin: () => true, storeBlob: async () => "sha256:x", sender, steps });
    const runner = new minion.TaskRunner({ sender: mr.sender(sender), agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }), defaultAgent: "m1", storeResult: mr.storeResult(async () => "sha256:plain"), scheduleEvery: () => () => undefined });
    mr.install(runner);
    await runner.assign({ task_id: `t-${attached}`, run_id: "r", mission_id: `mis-${attached}`, app_id: "a", app: { app_id: "a", source: "web", origin: APP, name: "Map" }, body: JSON.stringify({ app_origin: APP, instruction: "x", steps_meta: [{ instruction: "Find a climbing aircraft", done_when: "x", way_hint: "command:Aircraft in area" }] }) } as never);
    await runner.idle();
  }
  assert.deepEqual(asked, [true, undefined]);
});
