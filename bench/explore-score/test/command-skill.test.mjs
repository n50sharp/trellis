// D108k: command skills are filed by their whole text, and "working" means their one call returned data that meets the ability's "done".
// Real sockets on 127.0.0.1 only; the tool path uses the real toolClient + runToolWay.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { scoreSkills } from "../score-lib.mjs";
import { doneMet, commandOf, callCommandOnce } from "../command-skill.mjs";
import { toolClient, runToolWay } from "../../../auxiliary/packages/mission/src/learn/tool_way.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));
const key = json("answer-key.json");
const realRun = json("results/2026-12-05-f0e32a87c7.json");
const commands = json("test/fixtures/f0e32a87c7-commands.json").skills;

const ability = (id) => key.abilities.find((a) => a.id === id);

// ---- the real run, rebuilt as skills -----------------------------------------------------------------------------------------------

const realSkills = (calls = {}) =>
  realRun.placements.map((p) => {
    const extra = commands[p.skill];
    return {
      name: p.skill,
      app: { name: p.filedUnder },
      steps: p.steps,
      test: { status: p.working ? "working" : "not_working" },
      ...(extra ? { via: extra.via, command: extra.command } : {}),
      ...(calls[p.skill] ? { call: calls[p.skill] } : {}),
    };
  });

const placed = (r, name) => {
  const p = r.placements.find((x) => x.skill === name);
  assert.ok(p, `no placement for ${name}`);
  return p;
};
const abilityRow = (r, id) => r.abilities.find((a) => a.id === id);

const TRACK_DATA = { icao24: "4ca7b5", points: [{ lat: 51.4, lon: -0.4, t: 1 }, { lat: 51.5, lon: -0.3, t: 2 }] };
const INFO_DATA = { aircraft: { registration: "G-ABCD", type_name: "A320" }, route: { origin: "LHR", destination: "JFK" } };

test("answer-key.json is frozen", () => {
  const sha = createHash("sha256").update(readFileSync(join(root, "answer-key.json"))).digest("hex");
  assert.equal(sha, "02ecfbb883a7e954d9eddcb89cfab1e4c675bcab063141f4c4c3336f160163ef");
});

// ---- scoreSkills ------------------------------------------------------------------------------------------------------------------

test("real run re-scored: command skills are filed by their whole command text", () => {
  const r = scoreSkills(realSkills(), key);
  assert.ok(["C8", "C9"].includes(placed(r, "Find aircraft").ability), `Find aircraft on ${placed(r, "Find aircraft").ability}`);
  const want = {
    "Get aircraft info": "C10",
    "Get aircraft track": "C11",
    "Get recent launches": "C16",
    "Get traffic flow": "C23",
    "Get earthquakes": "C17",
    "Get vessel track": "C14",
    "Get cyclones": "C19",
    "Get weather map": "C19",
    "Find submarine cables": "C22",
  };
  for (const [name, id] of Object.entries(want)) assert.equal(placed(r, name).ability, id, name);
  for (const name of Object.keys(commands)) assert.equal(placed(r, name).also, null, `${name} also`);
});

test("real run re-scored: without a call every tool/read command skill is covered but not working", () => {
  const r = scoreSkills(realSkills(), key);
  for (const name of Object.keys(commands)) {
    const p = placed(r, name);
    assert.ok(p.ability, `${name} is unmatched`);
    assert.equal(abilityRow(r, p.ability).covered, true, `${name} covered`);
    assert.equal(p.working, false, `${name} working`);
  }
  for (const id of ["C10", "C11", "C16", "C23"]) {
    assert.equal(abilityRow(r, id).covered, true, `${id} covered`);
    assert.equal(abilityRow(r, id).working, false, `${id} working`);
  }
});

test("skills without a command keep today's behaviour", () => {
  const plain = realSkills().filter((s) => !s.command);
  const alone = scoreSkills(plain, key);
  const mixed = scoreSkills(realSkills(), key);
  for (const s of plain) {
    assert.deepEqual(placed(mixed, s.name), placed(alone, s.name), s.name);
    assert.equal(placed(mixed, s.name).working, s.test.status === "working", s.name);
  }
  assert.equal(placed(mixed, "Use DATA LAYERS").ability, "C6");
  const r = scoreSkills([{ name: "Go to a place", via: "tool", test: { status: "working" } }], key);
  assert.equal(r.placements[0].ability, "C1");
  assert.equal(r.placements[0].working, true);
});

test("a call that returned the data the ability asks for makes the skill working", () => {
  const r = scoreSkills(realSkills({ "Get aircraft track": { ok: true, data: TRACK_DATA }, "Get aircraft info": { ok: true, data: INFO_DATA } }), key);
  assert.equal(placed(r, "Get aircraft track").working, true);
  assert.equal(abilityRow(r, "C11").working, true);
  assert.equal(placed(r, "Get aircraft info").working, true);
  assert.equal(abilityRow(r, "C10").working, true);
});

test("aircraft info is not working unless the data has the route's origin and destination", () => {
  for (const route of [null, { origin: "LHR" }, { destination: "JFK" }, { origin: "", destination: "JFK" }]) {
    const r = scoreSkills(realSkills({ "Get aircraft info": { ok: true, data: { aircraft: INFO_DATA.aircraft, route } } }), key);
    assert.equal(placed(r, "Get aircraft info").working, false, JSON.stringify(route));
    assert.equal(abilityRow(r, "C10").covered, true);
    assert.equal(abilityRow(r, "C10").working, false);
  }
});

test("a failed call or empty data is not working, the ability stays covered", () => {
  const calls = [
    { ok: false, error: "the tool reported an error" },
    { ok: true, data: {} },
    { ok: true, data: null },
    { ok: true, data: { total: 0, points: [] } },
    { ok: true, data: { view: { lat: 1 }, points: [], icao24: "abc" } },
  ];
  for (const call of calls) {
    const r = scoreSkills(realSkills({ "Get aircraft track": call }), key);
    assert.equal(placed(r, "Get aircraft track").working, false, JSON.stringify(call));
    assert.equal(abilityRow(r, "C11").covered, true);
    assert.equal(abilityRow(r, "C11").working, false);
  }
});

test("a screen-state ability is not made working by data", () => {
  const r = scoreSkills(realSkills({ "Get recent launches": { ok: true, data: { total: 1, launches: [{ name: "Falcon 9", outcome: "success" }] } } }), key);
  assert.equal(placed(r, "Get recent launches").working, false);
  assert.equal(abilityRow(r, "C16").covered, true);
  assert.equal(abilityRow(r, "C16").working, false);
});

test("test.status alone does not make a tool or read command skill working", () => {
  for (const via of ["tool", "read"]) {
    const r = scoreSkills([{ name: "Get aircraft track", via, command: commands["Get aircraft track"].command, test: { status: "working" } }], key);
    assert.equal(r.placements[0].ability, "C11", via);
    assert.equal(r.placements[0].working, false, via);
    assert.equal(r.working, 0, via);
  }
});

test("a screen command skill is placed by the command text, working from test.status", () => {
  const skill = (status, call) => ({ name: "Get aircraft track", via: "screen", command: commands["Get aircraft track"].command, test: { status }, ...(call ? { call } : {}) });
  const yes = scoreSkills([skill("working")], key);
  assert.equal(yes.placements[0].ability, "C11");
  assert.equal(yes.placements[0].also, null);
  assert.equal(yes.placements[0].working, true);
  const no = scoreSkills([skill("not_working", { ok: true, data: TRACK_DATA })], key);
  assert.equal(no.placements[0].ability, "C11");
  assert.equal(no.placements[0].working, false);
});

test("a command that shares no word with any ability stays unmatched", () => {
  const r = scoreSkills(
    [{ name: "Get terrain height", via: "tool", command: { name: "get_terrain_height", description: "Ground height at a point.", inputs: ["lat", "lon"] }, call: { ok: true, data: { height_m: 12 } } }],
    key,
  );
  assert.equal(r.placements[0].ability, null);
  assert.equal(r.placements[0].also, null);
  assert.equal(r.placements[0].working, false);
  assert.equal(r.covers, 0);
  assert.deepEqual(r.unmatched, ["Get terrain height"]);
});

// ---- doneMet ----------------------------------------------------------------------------------------------------------------------

const NOT_DATA = [undefined, null, "", [], {}, { aircraft: null, route: null }, { total: 0, points: [] }, { view: { lat: 1 }, points: [], icao24: "abc" }];

function expectDone(id, data, ok) {
  const r = doneMet(data, ability(id));
  assert.equal(r.ok, ok, `${id} ${JSON.stringify(data)}: ${r.reason}`);
  assert.equal(typeof r.reason, "string");
}

test("doneMet: 'data returned' needs real data", () => {
  for (const id of ["C9", "C11", "C30", "C43"]) {
    for (const d of NOT_DATA) expectDone(id, d, false);
    for (const d of [TRACK_DATA, [{ callsign: "BAW1" }], { total: 3 }, { view: { lat: 1 }, points: [{ lat: 1, lon: 2 }], icao24: "abc" }]) expectDone(id, d, true);
  }
});

test("doneMet: C10 needs From and To at any depth", () => {
  for (const d of [INFO_DATA, { origin: { iata: "LHR" }, destination: { iata: "JFK" } }, { flight: { from: "Paris", to: "Rome" } }, { flights: [{ route: { origin: "LHR", destination: "JFK" } }] }]) expectDone("C10", d, true);
  const bad = [
    { aircraft: { type_name: "A320" }, route: null },
    { route: { origin: "LHR" } },
    { route: { destination: "JFK" } },
    { route: { origin: "LHR", destination: "" } },
    { route: { origin: null, destination: "JFK" } },
    { route: { origin: {}, destination: {} } },
  ];
  for (const d of [...NOT_DATA, ...bad]) expectDone("C10", d, false);
});

test("doneMet: C10 is not met by origin_country alone with a destination", () => {
  expectDone("C10", { origin_country: "France", destination: "JFK" }, false);
  expectDone("C10", { aircraft: [{ callsign: "X", origin_country: "France" }], route: { destination: "JFK" } }, false);
});

test("doneMet: a nearby or results list needs a non-empty list of objects", () => {
  for (const id of ["C31", "C28"]) {
    for (const d of [[{ name: "Cafe" }], { results: [{ name: "Cafe" }] }]) expectDone(id, d, true);
    for (const d of [...NOT_DATA, { results: [] }, { name: "Cafe" }, ["a", "b"], "three places"]) expectDone(id, d, false);
  }
});

test("doneMet: C33 needs a distance with a number", () => {
  for (const d of [{ distance: 12.5 }, { route: { distance: 1200, points: [{ lat: 1, lon: 2 }] } }]) expectDone("C33", d, true);
  for (const d of [...NOT_DATA, { route: { points: [{ lat: 1, lon: 2 }] } }, { distance: null }, { distance: "far" }]) expectDone("C33", d, false);
});

test("doneMet: a brief or an answer about the view needs any real data", () => {
  for (const id of ["C32", "C29"]) {
    for (const d of ["Quiet over the area.", { summary: "Quiet over the area." }]) expectDone(id, d, true);
    for (const d of NOT_DATA) expectDone(id, d, false);
  }
});

test("doneMet: screen-state done texts are never met by data", () => {
  const rich = { ...INFO_DATA, ...TRACK_DATA, distance: 5, results: [{ name: "x" }], following: true, layer: "on" };
  for (const id of ["C16", "C23", "C8"]) for (const d of [rich, [rich], "Following. Layer on.", true]) expectDone(id, d, false);
});

// ---- commandOf --------------------------------------------------------------------------------------------------------------------

const findItem = () => ({
  name: "Find aircraft",
  kind: "read",
  evidence: [{ source: "tool", text: "find_aircraft (Find aircraft by callsign.)" }],
  tool: { via: "mcp", endpoint: "/mcp", name: "find_aircraft", params: [{ name: "callsign", required: false }] },
});
const way = (...steps) => ({ via: "mcp", endpoint: "/mcp", steps });
const readStep = { tool: "find_aircraft", args: { callsign: "X" }, kind: "read" };
const FIND_COMMAND = { name: "find_aircraft", description: "Find aircraft by callsign.", inputs: ["callsign"] };

test("commandOf: the skill's tool, described by the seed list", () => {
  assert.deepEqual(commandOf({ tool: way(readStep) }, { items: [findItem()] }, { skillName: "Find aircraft", coverage: [] }), FIND_COMMAND);
});

test("commandOf: a tool the seed list does not have takes the step's argument names", () => {
  const tool = way({ tool: "get_other", args: { area: "Paris", limit: 3 }, kind: "read" });
  assert.deepEqual(commandOf({ tool }, { items: [findItem()] }, { skillName: "Get other", coverage: [] }), { name: "get_other", description: "", inputs: ["area", "limit"] });
});

test("commandOf: no tool on the skill, found through the coverage entry and its seed item", () => {
  const coverage = [{ name: "Find aircraft", skillName: "Look up a plane", via: "tool" }];
  assert.deepEqual(commandOf({}, { items: [findItem()] }, { skillName: "Look up a plane", coverage }), FIND_COMMAND);
});

test("commandOf: a read without a tool is described by the seed item's evidence", () => {
  const item = { name: "Road traffic", kind: "read", evidence: [{ source: "page", text: "Live road traffic in a city." }, { source: "page", text: "From TomTom." }] };
  const c = commandOf({}, { items: [item] }, { skillName: "Get traffic flow", coverage: [{ name: "Road traffic", skillName: "Get traffic flow", via: "read" }] });
  assert.equal(c.name, "Road traffic");
  assert.deepEqual(c.inputs, []);
  for (const e of item.evidence) assert.ok(c.description.includes(e.text), c.description);
});

test("commandOf: otherwise there is no command", () => {
  const item = { name: "Road traffic", kind: "read", evidence: [{ source: "page", text: "Live road traffic." }] };
  const seed = { items: [item] };
  assert.equal(commandOf({}, seed, { skillName: "Get traffic flow", coverage: [] }), undefined);
  assert.equal(commandOf({}, seed, { skillName: "Get traffic flow", coverage: [{ name: "Road traffic", skillName: "Another skill", via: "read" }] }), undefined);
  assert.equal(commandOf({}, seed, { skillName: "Get traffic flow", coverage: [{ name: "Road traffic", skillName: "Get traffic flow", via: "screen" }] }), undefined);
});

// ---- callCommandOnce --------------------------------------------------------------------------------------------------------------

/** A tiny JSON-RPC tool server on 127.0.0.1; `seen` holds the method of every request. */
async function toolServer(t, result) {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body);
      seen.push(msg.method);
      if (msg.id === undefined) return void res.writeHead(202).end();
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: msg.method === "tools/call" ? result : {} }));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const close = () =>
    new Promise((resolve) => {
      server.closeAllConnections();
      server.close(() => resolve());
    });
  t.after(close);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const fetcher = async (url, init) => {
    const r = await fetch(url, { method: init?.method, body: init?.body, headers: init?.headers, redirect: "error" });
    return { status: r.status, text: await r.text(), headers: Object.fromEntries(r.headers) };
  };
  return { client: toolClient(origin, fetcher), seen, calls: () => seen.filter((m) => m === "tools/call").length, close };
}

const ANSWER = { structuredContent: { total: 1, aircraft: [{ callsign: "X" }] }, content: [{ type: "text", text: "ok" }] };
const noRead = async () => assert.fail("read must not be used on the tool path");

test("callCommandOnce tool: calls the app's tool exactly once and returns its data", async (t) => {
  const s = await toolServer(t, ANSWER);
  const r = await callCommandOnce({ skillData: { tool: way(readStep) }, via: "tool", item: findItem() }, { client: s.client, runTool: runToolWay, read: noRead });
  assert.deepEqual(r, { ok: true, data: ANSWER.structuredContent });
  assert.equal(s.calls(), 1);
});

test("callCommandOnce tool: a tool error is reported, after one call", async (t) => {
  const s = await toolServer(t, { isError: true, content: [{ type: "text", text: "The tool failed" }] });
  const r = await callCommandOnce({ skillData: { tool: way(readStep) }, via: "tool", item: findItem() }, { client: s.client, runTool: runToolWay, read: noRead });
  assert.equal(r.ok, false);
  assert.match(r.error, /The tool failed/);
  assert.equal(s.calls(), 1);
});

test("callCommandOnce tool: nothing is called when any step or the item is a change", async (t) => {
  const s = await toolServer(t, ANSWER);
  const change = { tool: "set_layer", args: { on: true }, kind: "change" };
  const cases = [
    { skillData: { tool: way(change) }, item: findItem() },
    { skillData: { tool: way(readStep, change) }, item: findItem() },
    { skillData: { tool: way(readStep, change) }, item: undefined },
    { skillData: { tool: way(readStep) }, item: { ...findItem(), kind: "change" } },
  ];
  for (const c of cases) {
    const r = await callCommandOnce({ ...c, via: "tool" }, { client: s.client, runTool: runToolWay, read: noRead });
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, "string");
  }
  assert.equal(s.calls(), 0);
  assert.deepEqual(s.seen, []);
});

test("callCommandOnce tool: never throws (server gone, or the runner throws)", async (t) => {
  const s = await toolServer(t, ANSWER);
  await s.close();
  const args = { skillData: { tool: way(readStep) }, via: "tool", item: findItem() };
  const gone = await callCommandOnce(args, { client: s.client, runTool: runToolWay, read: noRead });
  assert.equal(gone.ok, false);
  assert.equal(typeof gone.error, "string");
  const thrown = await callCommandOnce(args, { client: s.client, runTool: async () => { throw new Error("boom"); }, read: noRead });
  assert.equal(thrown.ok, false);
  assert.equal(typeof thrown.error, "string");
});

const noRunTool = async () => assert.fail("the tool runner must not be used on the read path");
const readItem = () => ({ name: "Road traffic", kind: "read", evidence: [] });

test("callCommandOnce read: one read of the item returns its data", async () => {
  const item = readItem();
  const asked = [];
  const r = await callCommandOnce({ skillData: {}, via: "read", item }, { runTool: noRunTool, read: async (i) => (asked.push(i), { data: { speed: 0.8 } }) });
  assert.deepEqual(r, { ok: true, data: { speed: 0.8 } });
  assert.deepEqual(asked, [item]);
});

test("callCommandOnce read: no answer or a throwing read is not ok", async () => {
  const reads = [async () => undefined, async () => { throw new Error("boom"); }];
  for (const read of reads) {
    const r = await callCommandOnce({ skillData: {}, via: "read", item: readItem() }, { runTool: noRunTool, read });
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, "string");
  }
});

test("callCommandOnce read: without a read item nothing is read", async () => {
  let reads = 0;
  const read = async () => (reads++, { data: { a: 1 } });
  for (const item of [undefined, { ...readItem(), kind: "change" }]) {
    const r = await callCommandOnce({ skillData: {}, via: "read", item }, { runTool: noRunTool, read });
    assert.equal(r.ok, false);
    assert.equal(typeof r.error, "string");
  }
  assert.equal(reads, 0);
});
