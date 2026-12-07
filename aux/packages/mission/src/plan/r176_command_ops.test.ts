// R176 (Kheira; CHANGELOG R176): Changi run on Ryzen v1.0.16 (docs/e2e-ryzen/2026-12-08/M1-chat-v116-run1.txt): the agent's "listed the app's
// commands" answered "http://127.0.0.1:42003 has no learned ops" and "God's Eye View has no learned ops", and pane_act kind read answered
// "E_NOT_FOUND no learned op of http://127.0.0.1:42003 fits \"aircraft in area around Singapore Changi Airport\"", although the app had 14 learned
// commands (skills whose way is the app's own tool, made from its source) that the runner's command way runs. The agent side now sees the same
// commands, by the same app key as the runner (the app's origin, with or without a trailing slash, or the app's name), can run a read without
// asking, asks the owner before a change, and is told how old a command's data is. Real command host; a fake app (its tools) at the edge.
import assert from "node:assert/strict";
import { test } from "node:test";
import { commandOps, type CommandSkillView } from "./command_ops.ts";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";

const ORIGIN = "http://127.0.0.1:42003";
const APP = { name: "God's Eye View", origin: ORIGIN };
const T0 = Date.parse("2026-12-07T19:45:00Z");
const iso = (ms: number): string => new Date(ms).toISOString();
const way = (tool: string, args: Record<string, unknown>, kind: "read" | "change" = "read"): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args, kind }] });
const SKILLS: CommandSkillView[] = [
  { name: "Aircraft in area", goal: "Lists the aircraft inside an area", app: APP, way: way("aircraft_in_area", { area: { lat: 37.5013, lon: -94.9984, radius_km: 1000.05 } }) },
  { name: "Get aircraft info", goal: "The type, operator and route of one aircraft", app: APP, way: way("get_aircraft_info", { icao24: "a1b2c3" }) },
  { name: "Show in gods eye view", aliases: ["Show in God's Eye View"], goal: "Flies the map to a place", app: APP, way: way("show_in_gods_eye_view", { area: { lat: 37.5013, lon: -94.9984, radius_km: 1000.05 } }) },
  { name: "Delete bookmark", goal: "Deletes a saved bookmark", app: APP, way: way("delete_bookmark", { name: "home" }, "change") },
  { name: "Open the data layers panel", goal: "clicks", app: APP, way: { via: "mcp", endpoint: "/mcp", steps: [] } },
  { name: "List orders", goal: "Lists orders", app: { name: "Shop", origin: "https://shop.example" }, way: way("list_orders", {}) },
];

function rig(o: { rows?: () => Array<Record<string, unknown>>; approve?: boolean; pane?: boolean } = {}) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const asked: string[] = [];
  const clientFor: Array<{ origin: string; agentId: string; paneId?: string }> = [];
  const call = async (_w: unknown, step: ToolStep) => {
    calls.push({ tool: step.tool, args: step.args });
    if (step.tool === "aircraft_in_area") return { ok: true, data: { summary: "aircraft in the circle", data: { rows: (o.rows ?? (() => []))() } } };
    if (step.tool === "show_in_gods_eye_view") return { ok: true, data: { shown: true } };
    return { ok: true, data: { done: step.tool } };
  };
  const host = commandOps({
    commands: async () => SKILLS,
    client: (origin, agentId, paneId) => (clientFor.push({ origin, agentId, ...(paneId ? { paneId } : {}) }), o.pane === false ? undefined : { origin, call }),
    approve: async (ask) => (asked.push(`${ask.skill.name}: ${ask.words}`), o.approve ?? false),
    now: () => T0,
  });
  return { host, calls, asked, clientFor };
}

test("R176: the agent lists the app's commands by its origin, its origin with a slash, or its name (the run-1 'has no learned ops' calls)", async () => {
  const { host } = rig();
  for (const app of [ORIGIN, `${ORIGIN}/`, "God's Eye View", "god's eye view", `${ORIGIN}/#v=2&lat=1.36`]) {
    const names = (await host.list(app, "coder")).map((o) => o.name);
    assert.ok(names.includes("Aircraft in area"), `${app}: ${names.join(", ")}`);
    assert.ok(names.includes("Show in gods eye view"), app);
    assert.ok(!names.includes("List orders"), "never another app's command");
    assert.ok(!names.includes("Open the data layers panel"), "a skill with no command is not a command");
  }
  assert.deepEqual(await host.list("http://127.0.0.1:9999", "coder"), []);
  assert.equal(host.handles?.("God's Eye View"), true);
});

test("R176: each listed command says whether it only reads (runs without asking) or changes something (the owner is asked), and its inputs", async () => {
  const { host } = rig();
  const ops = await host.list(ORIGIN, "coder");
  const area = ops.find((o) => o.name === "Aircraft in area")!;
  assert.equal(area.kind, "read");
  assert.match(area.description, /Lists the aircraft inside an area/);
  assert.match(area.description, /only reads/);
  assert.deepEqual(Object.keys(area.params).sort(), ["area.lat", "area.lon", "area.radius_km"]);
  const del = ops.find((o) => o.name === "Delete bookmark")!;
  assert.equal(del.kind, "change");
  assert.match(del.description, /owner is asked first/);
  const info = ops.find((o) => o.name === "Get aircraft info")!;
  assert.equal(info.params["icao24"]?.required, true, "an id is never taken from what exploring saw");
  assert.equal(info.params["icao24"]?.default, undefined);
});

test("R176: pane_act kind read's plain words pick the app's read command (run 1: 'aircraft in area around Singapore Changi Airport')", async () => {
  const { host } = rig();
  assert.deepEqual(await host.match?.(ORIGIN, "aircraft in area around Singapore Changi Airport", "coder"), { name: "Aircraft in area" });
  assert.deepEqual(await host.match?.("God's Eye View", "the aircraft in the area near Changi", "coder"), { name: "Aircraft in area" });
  assert.equal(await host.match?.(ORIGIN, "delete the bookmark", "coder"), undefined, "a read never picks a command that changes something");
  assert.equal(await host.match?.(ORIGIN, "weather over Tokyo", "coder"), undefined);
});

test("R176: a read command runs at once with the agent's args (nested or dotted), from the agent's pane on the app, and answers as untrusted data", async () => {
  const fresh = iso(T0 - 20_000);
  const { host, calls, asked, clientFor } = rig({ rows: () => [{ icao24: "76cd71", callsign: "SIA5", lat: 1.4021, lon: 103.98, altitude_m: 640, time: fresh }] });
  const a = await host.call({ agentId: "coder", app: `${ORIGIN}/`, op: "Aircraft in area", args: { area: { lat: 1.3644, lon: 103.9915, radius_km: 30 } }, paneId: "p-1" });
  assert.ok(a.ok, JSON.stringify(a));
  assert.equal(a.tagged.trust, "untrusted");
  assert.match(JSON.stringify(a.tagged.data), /SIA5/);
  assert.deepEqual(calls[0], { tool: "aircraft_in_area", args: { area: { lat: 1.3644, lon: 103.9915, radius_km: 30 } } });
  assert.deepEqual(asked, [], "a read is never asked about");
  assert.deepEqual(clientFor[0], { origin: ORIGIN, agentId: "coder", paneId: "p-1" });
  const b = await host.call({ agentId: "coder", app: "God's Eye View", op: "show in God's Eye View", args: { "area.lat": "1.4021", "area.lon": "103.98" } });
  assert.ok(b.ok, JSON.stringify(b));
  assert.equal(calls[1]!.tool, "show_in_gods_eye_view", "found by its other name");
  assert.deepEqual((calls[1]!.args["area"] as Record<string, unknown>)["lat"], 1.4021, "text from the agent becomes the number the command takes");
});

test("R176: a command that changes something asks the owner first; a refusal changes nothing", async () => {
  const no = rig({ approve: false });
  const r = await no.host.call({ agentId: "coder", app: ORIGIN, op: "Delete bookmark", args: { name: "home" } });
  assert.equal(r.ok, false);
  assert.equal(no.asked.length, 1);
  assert.equal(no.calls.length, 0, "nothing was called");
  const yes = rig({ approve: true });
  const r2 = await yes.host.call({ agentId: "coder", app: ORIGIN, op: "Delete bookmark", args: { name: "home" } });
  assert.ok(r2.ok);
  assert.equal(yes.calls.length, 1);
});

test("R176: the answer says how old the data is: current, or NOT current with what to do (never a silent stale pick)", async () => {
  const fresh = rig({ rows: () => [{ callsign: "SIA5", lat: 1.4, lon: 104, time: iso(T0 - 30_000) }] });
  const f = await fresh.host.call({ agentId: "coder", app: ORIGIN, op: "Aircraft in area", args: {} });
  assert.ok(f.ok);
  assert.match(f.tagged.note ?? "", /current/);
  assert.doesNotMatch(f.tagged.note ?? "", /not current/i);
  const stale = rig({ rows: () => [{ callsign: "QFA2", lat: -0.21, lon: 105.8, time: "2026-12-07T12:32:59Z" }] });
  const s = await stale.host.call({ agentId: "coder", app: ORIGIN, op: "Aircraft in area", args: {} });
  assert.ok(s.ok);
  assert.match(s.tagged.note ?? "", /not current/i);
  assert.match(s.tagged.note ?? "", /12:32Z, over 7 hours old/);
  assert.match(s.tagged.note ?? "", /once more/);
  assert.match(s.tagged.note ?? "", /how old/);
});

test("R176: a missing id, an unknown command, no open pane: a plain failure that names what to do", async () => {
  const { host } = rig();
  const id = await host.call({ agentId: "coder", app: ORIGIN, op: "Get aircraft info", args: {} });
  assert.equal(id.ok, false);
  assert.match(id.ok ? "" : id.message, /icao24/);
  const none = await host.call({ agentId: "coder", app: ORIGIN, op: "Teleport", args: {} });
  assert.equal(none.ok ? "" : none.code, "op_not_found");
  assert.match(none.ok ? "" : none.message, /Aircraft in area/);
  const closed = rig({ pane: false });
  const c = await closed.host.call({ agentId: "coder", app: ORIGIN, op: "Aircraft in area", args: {} });
  assert.equal(c.ok ? "" : c.code, "op_no_pane");
});
