// R166 (Kheira v1.0.14; CHANGELOG R166): the command way reads the time of the data an app command answers with. A pick among the
// listed things prefers a fresh one over an old one and says so when all it has is old; a watch reading carries the data's own time
// (at_ms) so the runner can tell old data from live; refresh() re-runs the find command for a fresh pick when the followed one went old.
// The app is a FAKE set of commands (no network); the command way and the plan step specs are the real ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createCommandWay, type CommandTool } from "./command_step.ts";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import { specsOf } from "../runner/steps.ts";

const origin = "http://app.test:4173";
const T0 = Date.parse("2026-12-07T14:08:41Z");
const Z = (hhmmss: string): number => Date.parse(`2026-12-07T${hhmmss}Z`);

type Row = Record<string, unknown>;
const row = (id: string, callsign: string, alt: number, time: string | undefined): Row => ({
  id, callsign, lat: 1.36, lon: 104.0, altitude_m: alt, on_ground: false, vertical_rate_mps: 5, ...(time ? { time } : {}),
});

function fakeApp(o: { rows: () => Row[]; answerStamp?: string; track?: (icao24: unknown) => Row[] }) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const call = async (_way: unknown, step: ToolStep) => {
    calls.push({ tool: step.tool, args: step.args });
    if (step.tool === "aircraft_in_area") return { ok: true, data: { summary: "aircraft in the circle", source: "adsb.lol", ...(o.answerStamp ? { observed_at: o.answerStamp } : {}), data: { rows: o.rows() } } };
    if (step.tool === "get_aircraft_track") return { ok: true, data: { icao24: step.args["icao24"], points: (o.track ?? (() => []))(step.args["icao24"]) } };
    return { ok: true, data: {} };
  };
  const way = (tool: string, args: Record<string, unknown>): ToolWay => ({ via: "mcp", endpoint: "/mcp", steps: [{ tool, args, kind: "read" }] });
  const skills: Record<string, ToolWay> = {
    "Aircraft in area": way("aircraft_in_area", { area: { lat: 25, lon: 121, radius_km: 100 } }),
    "Aircraft track": way("get_aircraft_track", { icao24: "00dead" }),
  };
  const find = async (_pane: string, name: string): Promise<CommandTool | undefined> => (skills[name] ? { title: name, way: skills[name]!, client: { origin, call }, } : undefined);
  return { calls, find };
}

const PICK = "on_ground=false; vertical_rate_mps>0; lowest altitude_m";
const findStep = () =>
  specsOf({ instruction: "x", steps_meta: [{ instruction: "Find an aircraft leaving Changi", done_when: "one is chosen", way_hint: { skill: "command:Aircraft in area", inputs: { "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30", pick: PICK } } }] })[0]!;
const trackStep = () =>
  specsOf({ instruction: "x", steps_meta: [{ instruction: "Follow it", kind: "watch", every_s: 30, for_min: 10, done_when: "x", way_hint: { skill: "command:Aircraft track", inputs: { icao24: "@id" } } }] })[0]!;

const opts = (app: ReturnType<typeof fakeApp>) => ({ find: app.find, now: () => T0 });

test("R166: a pick prefers an aircraft with fresh data over a lower one whose data is an hour old", async () => {
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", 183, "2026-12-07T12:32:59Z"), row("sia5id", "SIA5", 900, "2026-12-07T14:08:30Z")] });
  const way = createCommandWay(opts(app));
  const got = await way.direct({ pane_id: "p", step: findStep() });
  assert.equal(got.status, "done");
  assert.match(got.message, /SIA5/);
  assert.doesNotMatch(got.message, /QFA2/);
  assert.doesNotMatch(got.message, /not current/);
  assert.equal(app.calls.length, 1);
  // the watch that follows reads the fresh pick, never the old one
  await way.watch({ pane_id: "p", step: trackStep() });
  assert.equal(app.calls.at(-1)!.args["icao24"], "sia5id");
});

test("R166/R173: when every listed aircraft is old, the find step looks again once, then says plainly the data is not current and leaves the step to the agent (no pick kept)", async () => {
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", 183, "2026-12-07T12:32:59Z"), row("vozid", "VOZ9", 300, "2026-12-07T12:20:00Z")] });
  const way = createCommandWay(opts(app));
  const got = await way.direct({ pane_id: "p", step: findStep() });
  assert.equal(app.calls.length, 2, "one more look, no more");
  assert.equal(got.status, "needs_agent", "old data never finishes the step");
  assert.doesNotMatch(got.message, /QFA2|VOZ9/, "the old pick is never posted");
  assert.match(got.message, /12:32Z/);
  assert.match(got.message, /over an hour old/);
  assert.match(got.message, /not current/);
  assert.match(String((got as { stale?: string }).stale), /over an hour old/);
  // nothing from the old data is remembered for the watch that follows
  const read = await way.watch({ pane_id: "p", step: trackStep() });
  assert.equal(read.readable, false);
  assert.equal(app.calls.filter((c) => c.tool === "get_aircraft_track").length, 0);
});

test("R166/R173: the answer's own time (observed_at) counts when the records carry none", async () => {
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", 183, undefined)], answerStamp: "2026-12-07T12:32:59Z" });
  const got = await createCommandWay(opts(app)).direct({ pane_id: "p", step: findStep() });
  assert.equal(got.status, "needs_agent");
  assert.match(got.message, /12:32Z, over an hour old/);
  assert.match(got.message, /not current/);
});

test("R166: data with no time anywhere is never called old", async () => {
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", 183, undefined)] });
  const got = await createCommandWay(opts(app)).direct({ pane_id: "p", step: findStep() });
  assert.equal(app.calls.length, 1);
  assert.doesNotMatch(got.message, /not current|old/);
});

test("R166: a watch reading carries the time of the track's newest point (at_ms), old or not", async () => {
  const track = (): Row[] => [
    { time: "2026-12-07T12:56:00Z", lat: -0.2, lon: 105.8, altitude_m: 8500 },
    { time: "2026-12-07T12:57:37Z", lat: -0.213, lon: 105.8257, altitude_m: 8534 },
  ];
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", 183, "2026-12-07T14:08:30Z")], track });
  const way = createCommandWay(opts(app));
  await way.direct({ pane_id: "p", step: findStep() });
  const read = await way.watch({ pane_id: "p", step: trackStep() });
  assert.equal(read.readable, true);
  assert.equal(read.target, "QFA2");
  assert.match(read.detail, /position -0\.2130, 105\.8257, altitude 8534 m, at 12:57:37Z/);
  assert.equal(read.at_ms, Z("12:57:37"));
});

test("R166: refresh runs the find command again for a fresh aircraft, not the one that went old, and the watch then follows it", async () => {
  let listing: Row[] = [row("qfa2id", "QFA2", 183, "2026-12-07T14:08:30Z")];
  const app = fakeApp({ rows: () => listing, track: () => [{ time: "2026-12-07T12:57:37Z", lat: -0.213, lon: 105.8257, altitude_m: 8534 }] });
  const way = createCommandWay(opts(app));
  await way.direct({ pane_id: "p", step: findStep() });
  // the feed now lists QFA2 (old) and a fresher SIA5
  listing = [row("qfa2id", "QFA2", 183, "2026-12-07T12:32:59Z"), row("sia5id", "SIA5", 900, "2026-12-07T14:08:35Z")];
  const got = await way.refresh!({ pane_id: "p", step: trackStep(), target: "QFA2" });
  assert.ok(got, "a fresh pick");
  assert.equal(got!.readable, true);
  assert.equal(got!.target, "SIA5");
  assert.equal(got!.at_ms, Z("14:08:35"));
  await way.watch({ pane_id: "p", step: trackStep(), target: "SIA5" });
  assert.equal(app.calls.at(-1)!.args["icao24"], "sia5id", "the watch reads the new pick");
});

test("R166: refresh gives nothing when the feed only has old data, or when there was no find command before", async () => {
  let listing: Row[] = [row("qfa2id", "QFA2", 183, "2026-12-07T14:08:30Z")];
  const app = fakeApp({ rows: () => listing });
  const way = createCommandWay(opts(app));
  assert.equal(await way.refresh!({ pane_id: "p", step: trackStep(), target: "QFA2" }), undefined, "no earlier find command on this pane");
  assert.equal(app.calls.length, 0);
  await way.direct({ pane_id: "p", step: findStep() });
  listing = [row("qfa2id", "QFA2", 183, "2026-12-07T12:32:59Z")];
  assert.equal(await way.refresh!({ pane_id: "p", step: trackStep(), target: "QFA2" }), undefined, "old data is not a fresh pick");
  listing = [row("qfa2id", "QFA2", 183, "2026-12-07T14:08:35Z")];
  assert.equal(await way.refresh!({ pane_id: "p", step: trackStep(), target: "QFA2" }), undefined, "the same aircraft is not another pick");
});

test("R166: the limit is configurable: with two hours the same data is fresh", async () => {
  const app = fakeApp({ rows: () => [row("qfa2id", "QFA2", 183, "2026-12-07T12:32:59Z")] });
  const got = await createCommandWay({ ...opts(app), staleAfterS: 7200 }).direct({ pane_id: "p", step: findStep() });
  assert.equal(app.calls.length, 1);
  assert.doesNotMatch(got.message, /not current/);
});

test("R166 (owner: \"Fallback is still working\"): an answer from the FALLBACK feed with fresh times is a normal pick; old times say only how old", async () => {
  const fresh = fakeApp({ rows: () => [{ ...row("sia5id", "SIA5", 900, "2026-12-07T14:08:35Z"), feed: "FALLBACK (no live feed)" }], answerStamp: "2026-12-07T14:08:30Z" });
  const ok = await createCommandWay(opts(fresh)).direct({ pane_id: "p", step: findStep() });
  assert.equal(fresh.calls.length, 1, "FALLBACK is not a reason to look again");
  assert.doesNotMatch(ok.message, /not current|old|failed/);
  const old = fakeApp({ rows: () => [{ ...row("qfa2id", "QFA2", 183, "2026-12-07T12:32:59Z"), feed: "FALLBACK (no live feed)" }] });
  const got = await createCommandWay(opts(old)).direct({ pane_id: "p", step: findStep() });
  assert.match(got.message, /12:32Z, over an hour old/);
  assert.doesNotMatch(got.message, /failed|no live feed|feed is down/i);
});
