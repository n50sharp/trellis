// R178 (Changi run on Ryzen v1.0.17, 8 Dec 05:21, mission m-01M9964DHRTMYF9JDVVPTCYV5H): the agent ran the app's show command
//   app_op {"app":"http://127.0.0.1:42003","op":"Show in gods eye view","args":{"area":{"lat":1.3644,"lon":103.9915,"radius_km":5}}}
// and got its answer {"url":"http://127.0.0.1:42003/#v=2&lat=1.3644&lon=103.9915&alt=9091&...","view":{...}} back, but nothing opened it:
// "The app's own \"Show in gods eye view\" command only handed back a target address and didn't actually move the map" (node.db events).
// The runner's direct way opens such a view link in the pane (R165); the agent's run of the same command now does too, and says so.
// Real command host (command_ops.ts); a fake app (its tools) and pane at the edge.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commandOps, type CommandSkillView } from "./command_ops.ts";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";

const ORIGIN = "http://127.0.0.1:42003";
const APP = { name: "God's Eye View", origin: ORIGIN };
const way = (tool: string, args: Record<string, unknown>): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args, kind: "read" }] });
const SKILLS: CommandSkillView[] = [
  { name: "Show in gods eye view", goal: "Flies the map to a place", app: APP, way: way("show_in_gods_eye_view", { area: { lat: 37.5, lon: -94.9, radius_km: 1000 } }) },
  { name: "Aircraft in area", goal: "Lists the aircraft inside an area", app: APP, way: way("aircraft_in_area", { area: { lat: 37.5, lon: -94.9, radius_km: 1000 } }) },
];
/** The run's own answer of "Show in gods eye view" (node.db). */
const SHOW_ANSWER = {
  url: "http://127.0.0.1:42003/#v=2&lat=1.3644&lon=103.9915&alt=9091&heading=0&pitch=-90&roll=0",
  view: { camera: { lat: 1.3644, lon: 103.9915, altitude_m: 9091, heading_deg: 0, pitch_deg: -90 }, layers: [], style: null, map: null, follow: null, annotations: [], street_level: null },
};

function rig(o: { show?: boolean; fail?: boolean } = {}) {
  const opened: Array<{ paneId?: string; url: string; agentId: string }> = [];
  const call = async (_w: unknown, step: ToolStep) => {
    if (step.tool === "show_in_gods_eye_view") return { ok: true, data: SHOW_ANSWER };
    return { ok: true, data: { summary: "aircraft in the circle", data: { rows: [{ callsign: "SIA322", url: "http://127.0.0.1:42003/#v=2&lat=1.37&lon=103.98", seen: "2026-12-07T21:23:00Z" }] } } };
  };
  const host = commandOps({
    commands: async () => SKILLS,
    client: (origin) => ({ origin, call }),
    ...(o.show === false
      ? {}
      : {
          show: async (p: { origin: string; agentId: string; paneId?: string; url: string }) => {
            if (o.fail) throw new Error("the pane is closed");
            opened.push({ ...(p.paneId ? { paneId: p.paneId } : {}), url: p.url, agentId: p.agentId });
            return p.paneId ?? "p-01M9965BJK9P7AK4GCHF0RNWKQ";
          },
        }),
    now: () => Date.parse("2026-12-07T21:24:00Z"),
  });
  return { host, opened };
}

test("R178: the agent's 'Show in gods eye view' opens the view link it answered in the pane, and the answer says the map moved", async () => {
  const { host, opened } = rig();
  const r = await host.call({ agentId: "overlord", app: ORIGIN, op: "Show in gods eye view", args: { area: { lat: 1.3644, lon: 103.9915, radius_km: 5 } } });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(opened, [{ url: SHOW_ANSWER.url, agentId: "overlord" }]);
  assert.ok(r.ok && /shown on the app screen: opened http:\/\/127\.0\.0\.1:42003\/#v=2&lat=1\.3644&lon=103\.9915.* in pane p-01M9965BJK9P7AK4GCHF0RNWKQ, so the map has moved there/.test(r.tagged.note ?? ""), JSON.stringify(r));
  // from a named pane, the view opens in that pane
  const named = rig();
  await named.host.call({ agentId: "overlord", app: ORIGIN, op: "Show in gods eye view", args: { area: { lat: 1.35, lon: 103.98, radius_km: 2 } }, paneId: "p-7" });
  assert.equal(named.opened[0]?.paneId, "p-7");
});

test("R178: a read that is not a show command is only handed back (no view opened); a failed open is said plainly", async () => {
  const { host, opened } = rig();
  const r = await host.call({ agentId: "overlord", app: ORIGIN, op: "Aircraft in area", args: { area: { lat: 1.3644, lon: 103.9915, radius_km: 30 } } });
  assert.equal(r.ok, true);
  assert.deepEqual(opened, [], "a data read never moves the map by itself");
  assert.ok(r.ok && !/shown on the app screen/.test(r.tagged.note ?? ""), JSON.stringify(r));
  const bad = rig({ fail: true });
  const b = await bad.host.call({ agentId: "overlord", app: ORIGIN, op: "Show in gods eye view", args: { area: { lat: 1.3644, lon: 103.9915, radius_km: 5 } } });
  assert.ok(b.ok && /not shown on the app screen: opening its view failed \(the pane is closed\)/.test(b.tagged.note ?? ""), JSON.stringify(b));
});
