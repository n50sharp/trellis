// D109c (Kheira v1.0.8): the parts of a command step one by one: the hint forms, the call's arguments, reading answers, and the plan checks.
// The app is a fake tool client; everything else is real. No network.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { ToolStep, ToolWay } from "../learn/tool_way.ts";
import type { StepSpec } from "../runner/steps.ts";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { commandArgs, commandHint, commandInputNames, commandOf, createCommandWay, pickRow, type CommandTool } from "./command_step.ts";
import type { PlanContext } from "./parse.ts";
import { parsePlanReply, planningPrompt } from "./turn.ts";

const mem = (o: Record<string, string | number> = {}) => new Map<string, string | number | boolean>(Object.entries(o));

test("the three way_hint forms name the same command; other hints are not commands", () => {
  assert.deepEqual(commandOf("command:Track"), { name: "Track", inputs: {} });
  assert.deepEqual(commandOf({ skill: "command:Track", inputs: { icao24: "@id", n: 5, on: true, obj: { x: 1 }, list: [1], none: null } }), { name: "Track", inputs: { icao24: "@id", n: "5", on: "true", obj: '{"x":1}' } });
  assert.deepEqual(commandOf({ command: "Track", inputs: { a: "b" } }), { name: "Track", inputs: { a: "b" } });
  assert.deepEqual(commandOf({ command: "command:Track" }), { name: "Track", inputs: {} });
  for (const h of ["direct", "agent", "command:", "command:  ", { skill: "Track" }, ["command:Track"], null, undefined]) assert.equal(commandOf(h), undefined, JSON.stringify(h));
  assert.deepEqual(commandHint({ name: "Track", inputs: { a: "b" } }), { skill: "command:Track", inputs: { a: "b" } });
  assert.deepEqual(commandInputNames({ area: { lat: 1, lon: 2 }, kind: "x", bbox: [1, 2] }), ["area.lat", "area.lon", "kind", "bbox"]);
});

test("@field is taken from an earlier answer; a field nothing gave means missing", () => {
  assert.deepEqual(commandArgs({ icao24: "00dead" }, { icao24: "@id" }, mem({ id: "76cd71" })), { args: { icao24: "76cd71" }, missing: [] });
  assert.ok(commandArgs({ icao24: "00dead" }, { icao24: "@id" }, mem()).missing.includes("icao24"));
  assert.deepEqual(commandArgs({ limit: 5 }, { limit: "@count" }, mem()).missing, ["limit"]);
});

test("an identifier learned while exploring is never reused", () => {
  for (const key of ["icao24", "callsign"]) {
    const r = commandArgs({ [key]: "LEARNED1" }, {}, mem());
    assert.deepEqual(r.missing, [key]);
    assert.ok(!(key in r.args));
    assert.deepEqual(commandArgs({ [key]: "LEARNED1" }, { [key]: "<from step 1>" }, mem()).missing, [key], "a blank left by the planner is not a value");
    assert.deepEqual(commandArgs({ [key]: "LEARNED1" }, {}, mem({ [key]: "NEW2" })).args, { [key]: "NEW2" });
  }
});

test("naming the thing another way drops the other identity key", () => {
  assert.deepEqual(commandArgs({ callsign: "OLD1", limit: 3 }, { icao24: "76cd71" }, mem({ callsign: "SIA321" })), { args: { limit: 3, icao24: "76cd71" }, missing: [] });
});

test("place with lat and lon: the name first, the numbers as the second form, radius 30 unless given", () => {
  const learned = { area: { lat: 25, lon: 121, radius_km: 100 } };
  const r = commandArgs(learned, { "area.place": "Changi Airport", "area.lat": "1.36", "area.lon": "103.99" }, mem());
  assert.deepEqual(r.args, { area: { place: "Changi Airport" } });
  assert.deepEqual(r.fallback, { area: { lat: 1.36, lon: 103.99, radius_km: 30 } });
  const top = commandArgs({ lat: 0, lon: 0 }, { place: "Changi", lat: "1.36", lon: "103.99", radius_km: "12" }, mem());
  assert.deepEqual(top.args, { place: "Changi" });
  assert.deepEqual(top.fallback, { lat: 1.36, lon: 103.99, radius_km: 12 });
  const bare = commandArgs(learned, { place: "Changi" }, mem());
  assert.deepEqual(bare.args, { area: { place: "Changi" } });
  assert.equal(bare.fallback, undefined);
});

test("text becomes a number or true/false; identifiers and learned text stay text; unparsable stays text", () => {
  const r = commandArgs(
    { limit: 1, live: false, kind: "a", icao24: "x", bbox: [0, 0, 0, 0], depth: 2 },
    { limit: "25", live: "TRUE", kind: "7", icao24: "000123", bbox: "[1, 2, 3, 4]", depth: "deep" },
    mem(),
  );
  assert.deepEqual(r.args, { limit: 25, live: true, kind: "7", icao24: "000123", bbox: [1, 2, 3, 4], depth: "deep" });
});

test("pick: every condition must hold, lowest/highest orders the rest, nothing matching gives nothing", () => {
  const rows = [
    { id: "a", on_ground: true, vertical_rate_mps: 0, altitude_m: 0 },
    { id: "b", callsign: "B", on_ground: false, vertical_rate_mps: 5, altitude_m: 3000 },
    { id: "c", callsign: "C", on_ground: false, vertical_rate_mps: 9, altitude_m: 900 },
  ];
  assert.equal(pickRow(rows, "on_ground=false; vertical_rate_mps>0; lowest altitude_m")?.["id"], "c");
  assert.equal(pickRow(rows, "on_ground=false and highest altitude_m")?.["id"], "b");
  assert.equal(pickRow(rows, "vertical_rate_mps>=5, vertical_rate_mps<9")?.["id"], "b");
  assert.equal(pickRow(rows, "callsign!=B; on_ground=false")?.["id"], "c");
  assert.equal(pickRow(rows, undefined)?.["id"], "b", "no rule: the first with a callsign");
  assert.equal(pickRow([{ id: "z" }], undefined)?.["id"], "z");
  assert.equal(pickRow(rows, "altitude_m>20000"), undefined);
  assert.equal(pickRow(rows, "altitude_m>20000; lowest altitude_m"), undefined);
  assert.equal(pickRow(rows, "nosuchfield=1"), undefined);
});

/** A command way over a fake app whose answers are given per call. */
function rig(args: Record<string, unknown>, answers: Array<unknown>) {
  const calls: Array<Record<string, unknown>> = [];
  let i = 0;
  const way: ToolWay = { via: "mcp", endpoint: "/mcp", steps: [{ tool: "t", args, kind: "read" }] };
  const client: CommandTool["client"] = {
    origin: "http://app.test",
    call: async (_w: unknown, step: ToolStep) => {
      calls.push(step.args);
      const a = answers[Math.min(i++, answers.length - 1)];
      if (a instanceof Error) return { ok: false, error: a.message };
      return { ok: true, data: a, text: JSON.stringify(a) };
    },
  };
  return { calls, way: createCommandWay({ find: async () => ({ title: "Cmd", way, client }) }) };
}
const spec = (inputs: Record<string, string> = {}): StepSpec => ({ command: { name: "Cmd", inputs } }) as StepSpec;

test("a missing @field means no call at all", async () => {
  const r = rig({ icao24: "00dead" }, [{ ok: true }]);
  const res = await r.way.direct({ pane_id: "p", step: spec({ icao24: "@id" }) });
  assert.equal(res.status, "failed");
  assert.match(res.message!, /needs icao24/);
  assert.equal((await r.way.watch({ pane_id: "p", step: spec() })).readable, false);
  assert.deepEqual(r.calls, []);
});

test("a failing place name is retried once with the numbers, and only once", async () => {
  const r = rig({ area: { lat: 0, lon: 0 } }, [new Error("no"), new Error("still no"), { rows: [] }]);
  const res = await r.way.direct({ pane_id: "p", step: spec({ "area.place": "X", "area.lat": "1", "area.lon": "2" }) });
  assert.equal(res.status, "failed");
  assert.match(res.message!, /still no/);
  assert.deepEqual(r.calls, [{ area: { place: "X" } }, { area: { lat: 1, lon: 2, radius_km: 30 } }]);
});

test("nothing matching the pick fails the step in plain words", async () => {
  const r = rig({}, [{ rows: [{ id: "a", altitude_m: 10 }] }]);
  const res = await r.way.direct({ pane_id: "p", step: spec({ pick: "altitude_m>100" }) });
  assert.equal(res.status, "failed");
  assert.match(res.message!, /1 answered, none fits altitude_m>100/);
});

test("a watch keeps its target while it is listed and says the new one when it is lost", async () => {
  const a = { id: "1", callsign: "AAA", lat: 1, lon: 2 };
  const b = { id: "2", callsign: "BBB", lat: 3, lon: 4 };
  const r = rig({}, [{ rows: [a, b] }, { rows: [b, a] }, { rows: [b] }]);
  const first = await r.way.watch({ pane_id: "p", step: spec() });
  assert.equal(first.target, "AAA");
  const second = await r.way.watch({ pane_id: "p", step: spec(), target: first.target! });
  assert.equal(second.target, "AAA");
  assert.match(second.detail, /position 1\.0000, 2\.0000/);
  const third = await r.way.watch({ pane_id: "p", step: spec(), target: first.target! });
  assert.equal(third.target, "BBB");
  assert.equal(third.readable, true);
});

test("a track is read at its latest point by time, whatever the order", async () => {
  const at = (s: string, lat: number) => ({ time: `2026-01-01T00:${s}Z`, lat, lon: 1 });
  const r = rig({}, [{ points: [at("01:00", 1), at("03:00", 3), at("02:00", 2)] }]);
  const seen = await r.way.watch({ pane_id: "p", step: spec(), target: "AAA" });
  assert.equal(seen.readable, true);
  assert.equal(seen.target, "AAA");
  assert.match(seen.detail, /position 3\.0000.*at 00:03:00Z/);
});

test("a list with no rows is not readable and fails a once step", async () => {
  const r = rig({}, [{ summary: "0 aircraft here.", rows: [] }]);
  assert.deepEqual(await r.way.watch({ pane_id: "p", step: spec() }), { readable: false, detail: "0 aircraft here." });
  const res = await r.way.direct({ pane_id: "p", step: spec() });
  assert.equal(res.status, "failed");
  assert.match(res.message!, /answered but 0 aircraft here/);
});

test("an answer with only a summary (type or route information) is done", async () => {
  const r = rig({}, [{ summary: "Airbus A320, Singapore to Taipei." }]);
  const res = await r.way.direct({ pane_id: "p", step: spec() });
  assert.equal(res.status, "done");
  assert.match(res.message!, /"Cmd" answered: Airbus A320, Singapore to Taipei\./);
});

const origin = "http://app.test:4173";
const cmd = (tool: string, reads_only = true) => ({ tool, inputs: ["a"], reads_only });
const skills: AppAbilitiesSkills = [
  { name: "Area", inputs: [], goal: "Lists things", command: cmd("things_in_area") },
  { name: "Clear", inputs: [], goal: "Removes all", command: cmd("clear_all", false) },
  { name: "Go to [place]", inputs: ["place"], goal: "Moves the map" },
];
type AppAbilitiesSkills = NonNullable<PlanContext["app_abilities"]>[number]["skills"];

function ctx(abilities: PlanContext["app_abilities"]): PlanContext {
  return {
    mission: { mission_id: "m", objective: "o", success_criteria: ["c"], scope: null, apps: [origin], time_window: null, constraints: [], interests: [], state: "draft", plan_revision: 0 },
    allowed_apps: [origin],
    minions: [{ node_id: "n1", name: "ryzen", capabilities: [], pane_apps: [] }],
    ...(abilities ? { app_abilities: abilities } : {}),
  };
}
const listed = ctx([{ app: origin, node_id: "n1", skills, features: [] }]);
const plan = (way_hint: unknown, c: PlanContext, extra: Record<string, unknown> = {}) =>
  parsePlanReply(JSON.stringify({ steps: [{ assignee: "minion:n1", app_origin: origin, criterion_refs: [1], instruction: "do it", way_hint, ...extra }] }), c);
const hintOf = (r: ReturnType<typeof plan>) => {
  assert.ok(r.ok, r.ok ? "" : r.error);
  return r.steps[0]!.way_hint;
};

test("plan check: an unknown command is refused when the app has abilities, taken as written when none are listed", () => {
  const refused = plan("command:Nope", listed);
  assert.ok(!refused.ok);
  assert.match(refused.error, /command "Nope" is not a command of this app/);
  assert.deepEqual(hintOf(plan({ command: "Nope", inputs: { a: "1" } }, ctx(undefined))), { skill: "command:Nope", inputs: { a: "1" } });
});

test("plan check: a tool name or a command skill's name given as a plain skill becomes a command", () => {
  const want = { skill: "command:Area", inputs: { a: "1" } };
  assert.deepEqual(hintOf(plan({ skill: "things_in_area", inputs: { a: "1" } }, listed)), want);
  assert.deepEqual(hintOf(plan({ skill: "Area", inputs: { a: "1" } }, listed)), want);
  assert.deepEqual(hintOf(plan("command:things_in_area", listed)), { skill: "command:Area", inputs: {} });
  assert.deepEqual(hintOf(plan({ skill: "Go to [place]", inputs: { place: "Tokyo" } }, listed)), { skill: "Go to [place]", inputs: { place: "Tokyo" } });
});

test("plan check: a watch with a command that changes something is refused", () => {
  const watch = { kind: "watch", for_min: 1 };
  const refused = plan("command:Clear", listed, watch);
  assert.ok(!refused.ok);
  assert.match(refused.error, /a watch only repeats a command that reads/);
  assert.ok(plan("command:Clear", listed).ok);
  assert.ok(plan("command:Area", listed, watch).ok);
});

test("the planning prompt has command lines only when some skill is a command", () => {
  const none = planningPrompt(ctx([{ app: origin, node_id: "n1", skills: [skills[2]!], features: [] }]));
  assert.doesNotMatch(none, /A command is the app answering|command "|"@<field>"/);
  const some = planningPrompt(listed);
  assert.match(some, /A command is the app answering/);
  assert.match(some, /command "Area" \[app command, only reads\] inputs=\[a\]: Lists things/);
  assert.match(some, /command "Clear" \[app command, changes something, asks the owner first\]/);
});

test("the app card keeps a skill's command and drops a badly shaped one", async () => {
  const card = [
    { name: "Good", inputs: [], goal: "g", status: "working", command: { tool: "t", inputs: ["a", 5], reads_only: true, answers: ["id", null] } },
    { name: "No tool", inputs: [], goal: "g", status: "working", command: { inputs: ["a"], reads_only: true } },
    { name: "Odd", inputs: [], goal: "g", status: "working", command: { tool: "u", inputs: "a", reads_only: "yes" } },
  ] as unknown as AbilitySkill[];
  const out = await collectAppAbilities(async () => ({ skills: card }))({ apps: [origin], minions: ctx(undefined).minions });
  const by = Object.fromEntries(out[0]!.skills.map((s) => [s.name, s.command]));
  assert.deepEqual(by["Good"], { tool: "t", inputs: ["a"], reads_only: true, answers: ["id"] });
  assert.equal(by["No tool"], undefined);
  assert.deepEqual(by["Odd"], { tool: "u", inputs: [], reads_only: false });
});

test("an empty side list does not make an answer empty; a missing id is named once; == works in a pick", async () => {
  const client = { origin: "http://app.test", call: async () => ({ ok: true, data: { summary: "Airbus A320.", type: "A320", photos: [] } }) };
  const way = createCommandWay({ find: async () => ({ title: "Info", way: { via: "mcp" as const, endpoint: "/mcp", steps: [{ tool: "info", args: {}, kind: "read" as const }] }, client }) });
  const got = await way.direct({ pane_id: "p", step: { n: 1, instruction: "x", goal: "x", done_when: "x", kind: "once", command: { name: "Info", inputs: {} } } });
  assert.equal(got.status, "done");
  assert.match(got.message, /Airbus A320/);
  assert.deepEqual(commandArgs({ icao24: "x" }, { icao24: "@id" }, new Map()).missing, ["icao24"]);
  assert.equal(pickRow([{ id: "a", on_ground: true }, { id: "b", on_ground: false }], "on_ground == false")?.["id"], "b");
  assert.deepEqual(
    commandArgs({ area: { lat: 37.5, lon: -94.9, radius_km: 1000 } }, { area: '{"lat":1.36,"lon":103.99,"radius_km":25}' }, new Map()).args,
    { area: { lat: 1.36, lon: 103.99, radius_km: 25 } },
  );
});
