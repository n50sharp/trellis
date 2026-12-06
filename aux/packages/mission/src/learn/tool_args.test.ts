// D108h: choosing a safe value for each input of a tool, from the app's own words and earlier answers (nothing here names a real app).
import assert from "node:assert/strict";
import { test } from "node:test";
import { parseToolList, hintFrom, type SeedItem } from "./seed.ts";
import { guessToolArgs, rememberValues, tryTool, withListedChoice, type ToolClient, type ToolMemory } from "./tool_way.ts";

const list = (tools: unknown[]) => parseToolList(JSON.stringify({ result: { tools } }));

test("D108h: parseToolList keeps types, listed choices, bounds, quoted examples and an object's own inputs", () => {
  const [t] = list([
    {
      name: "things_in_area",
      description: "d",
      inputSchema: {
        type: "object",
        properties: {
          area: { type: "object", description: 'Where to look: a name such as "Taiwan" or a box.', properties: { place: { type: "string" }, lat: { type: "number", minimum: -90, maximum: 90 } } },
          kind: { type: "string", enum: ["plane", "boat"] },
          code: { type: "string", description: 'Six characters, such as "a1b2c3".' },
          password: { type: "string", description: 'such as "hunter2"' },
        },
        required: ["area"],
      },
    },
  ]);
  const by = Object.fromEntries(t!.params!.map((p) => [p.name, p]));
  assert.equal(by["area"]!.type, "object");
  assert.equal(by["area"]!.hint, "Taiwan");
  assert.deepEqual(by["area"]!.parts!.map((p) => p.name), ["place", "lat"]);
  assert.equal(by["area"]!.parts![1]!.min, -90);
  assert.equal(by["kind"]!.choice, "plane");
  assert.equal(by["code"]!.hint, "a1b2c3");
  assert.equal(by["password"]!.hint, undefined, "a private-looking input never gets a value");
});

test("D108h: hintFrom takes an instance from the app's words, a number only for a number input", () => {
  assert.equal(hintFrom('such as "UAL123"'), "UAL123");
  assert.equal(hintFrom('e.g. "5"', "number"), 5);
  assert.equal(hintFrom('e.g. "five"', "number"), undefined);
  assert.equal(hintFrom("no quotes here"), undefined);
});

test("D108h: guessToolArgs fills a required input from an example, an earlier answer, a choice, a quoted instance or its type", () => {
  const t = list([
    {
      name: "x",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string" }, kind: { type: "string", enum: ["a", "b"] }, n: { type: "integer", minimum: 1, maximum: 9 }, flag: { type: "boolean" }, q: { type: "string" } },
        required: ["id", "kind", "n", "flag", "q"],
      },
    },
  ])[0]!;
  const none = guessToolArgs(t);
  assert.deepEqual(none.missing.sort(), ["id", "q"]);
  assert.deepEqual({ kind: none.args["kind"], n: none.args["n"], flag: none.args["flag"] }, { kind: "a", n: 5, flag: false });
  const mem: ToolMemory = new Map();
  rememberValues({ items: [{ ID: "abc123", name: "n1", token: "SECRET" }] }, mem);
  assert.equal(mem.get("id"), "abc123");
  assert.equal(mem.has("token"), false, "a private-looking field is never kept");
  assert.deepEqual(guessToolArgs(t, mem).missing, ["q"]);
});

test("D108h: an object input is built from its required parts, or from the first text part the app's words can fill", () => {
  const t = list([
    { name: "area_tool", inputSchema: { type: "object", properties: { area: { type: "object", description: 'such as "Taiwan"', properties: { place: { type: "string" }, lat: { type: "number" }, lon: { type: "number" } } } }, required: ["area"] } },
    { name: "box_tool", inputSchema: { type: "object", properties: { box: { type: "object", properties: { lat: { type: "number", minimum: 0, maximum: 10 }, lon: { type: "number", minimum: 0, maximum: 20 } }, required: ["lat", "lon"] } }, required: ["box"] } },
    { name: "bare", inputSchema: { type: "object", properties: { where: { type: "object", properties: { place: { type: "string" } } } }, required: ["where"] } },
  ]);
  assert.deepEqual(guessToolArgs(list([{ name: "a", inputSchema: { type: "object", properties: { area: { type: "object", description: 'such as "Taiwan"', properties: { place: { type: "string" }, lat: { type: "number" } } } }, required: ["area"] } }])[0]!).args, { area: { place: "Taiwan" } });
  assert.equal(t.length, 3);
  assert.deepEqual(guessToolArgs(t[0]!).args, { area: { place: "Taiwan" } });
  assert.deepEqual(guessToolArgs(t[1]!).args, { box: { lat: 5, lon: 10 } });
  assert.deepEqual(guessToolArgs(t[2]!).missing, ["where"]);
});

test("D108h: tryTool adds one optional input at a time when the app says no, and remembers what the app answered", async () => {
  const item: SeedItem = {
    name: "Find thing",
    kind: "read",
    evidence: [],
    tool: { via: "mcp", endpoint: "/mcp", name: "find_thing", params: [{ name: "code", required: false, type: "string" }, { name: "label", required: false, type: "string", hint: "L1" }] },
  };
  const calls: unknown[] = [];
  const client: ToolClient = {
    origin: "http://x",
    async call(_w, step) {
      calls.push(step.args);
      return "label" in (step.args ?? {}) ? { ok: true, data: { items: [{ code: "zz9" }] }, text: "" } : { ok: false, error: "the tool reported an error (give one of code or label)" };
    },
  };
  const mem: ToolMemory = new Map();
  const r = await tryTool(client, item, mem);
  assert.deepEqual(calls, [{}, { label: "L1" }]);
  assert.deepEqual(r.way?.steps[0]?.args, { label: "L1" });
  assert.equal(mem.get("code"), "zz9");
  // a change tool is never called
  calls.length = 0;
  const c = await tryTool(client, { ...item, kind: "change" }, mem);
  assert.equal(calls.length, 0);
  assert.ok(c.way);
});

test("D108h: a tool named for a satellite pass is not a password tool; a password-like tool still is not called", async () => {
  const calls: string[] = [];
  const { toolClient } = await import("./tool_way.ts");
  const c = toolClient("http://x", async (_u, init) => {
    const rpc = JSON.parse(init?.body ?? "{}") as { method?: string; params?: { name?: string } };
    if (rpc.method === "tools/call") calls.push(String(rpc.params?.name));
    return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: "{}" }] } }) };
  });
  const way = { via: "mcp" as const, endpoint: "/mcp" };
  assert.equal((await c.call(way, { tool: "next_satellite_pass", args: {}, kind: "read" })).ok, true);
  assert.equal((await c.call(way, { tool: "reset_password", args: {}, kind: "read" })).ok, false);
  assert.deepEqual(calls, ["next_satellite_pass"]);
});

test("D108h: when the app lists the choices an input must be one of, the first is tried; when the app is down nothing more is tried and it is not asked again", async () => {
  const mk = (error: string): { item: SeedItem; client: ToolClient; calls: unknown[] } => {
    const calls: unknown[] = [];
    return {
      calls,
      item: { name: "Find places", kind: "read", evidence: [], tool: { via: "mcp", endpoint: "/mcp", name: "find_places", params: [{ name: "kind", required: false, type: "string" }, { name: "label", required: false, type: "string", hint: "L1" }] } },
      client: {
        origin: "http://x",
        async call(_w, step) {
          calls.push(step.args);
          const k = (step.args as { kind?: string } | undefined)?.kind;
          return k === "dams" ? { ok: true, data: { items: [{ id: "d1" }] } } : { ok: false, error: error };
        },
      },
    };
  };
  const a = mk('the tool reported an error (arguments.kind must be one of "dams", "lakes")');
  const ra = await tryTool(a.client, a.item);
  assert.deepEqual(a.calls, [{}, { kind: "dams" }]);
  assert.deepEqual(ra.way?.steps[0]?.args, { kind: "dams" });
  const b = mk("the tool reported an error (The tool failed; try again later)");
  const rb = await tryTool(b.client, b.item);
  assert.deepEqual(b.calls, [{}], "no input is added when the app is simply down");
  assert.equal(rb.way, undefined);
  assert.notEqual(rb.retry, true);
  const c = mk("the tool reported an error (Give exactly one of kind or label)");
  const rc = await tryTool(c.client, c.item);
  assert.equal(rc.retry, true);
});

test("D108h: a listed choice inside an object is set where the app points, and stays for the next try", async () => {
  const calls: unknown[] = [];
  const item: SeedItem = {
    name: "Find places",
    kind: "read",
    evidence: [],
    tool: { via: "mcp", endpoint: "/mcp", name: "find_places", params: [{ name: "query", required: true, type: "object", parts: [{ name: "label", required: true, type: "string", hint: "L1" }] }, { name: "limit", required: false, type: "integer" }] },
  };
  const client: ToolClient = {
    origin: "http://x",
    async call(_w, step) {
      calls.push(step.args);
      const a = step.args as { query?: { kind?: string }; limit?: number };
      if (a.query?.kind !== "dams") return { ok: false, error: 'the tool reported an error (arguments.query.kind must be one of "dams", "lakes")' };
      if (a.limit === undefined) return { ok: false, error: "the tool reported an error (Give a limit: it is required)" };
      return { ok: true, data: { items: [{ id: "d1" }] } };
    },
  };
  const r = await tryTool(client, item);
  assert.deepEqual(calls, [{ query: { label: "L1" } }, { query: { label: "L1", kind: "dams" } }, { query: { label: "L1", kind: "dams" }, limit: 1 }]);
  assert.deepEqual(r.way?.steps[0]?.args, { query: { label: "L1", kind: "dams" }, limit: 1 });
});

test("D108h: withListedChoice writes only under the tool's own inputs, never a private or prototype name", () => {
  const params = [{ name: "area" }];
  const msg = (path: string) => `arguments${path} must be one of "a", "b"`;
  assert.deepEqual(withListedChoice({}, params, msg(".area.kinds[0].name")), { area: { kinds: [{ name: "a" }] } });
  assert.equal(withListedChoice({}, params, msg(".other.kind")), undefined);
  assert.equal(withListedChoice({}, params, msg(".area.__proto__.x")), undefined);
  assert.equal(withListedChoice({}, params, msg(".area.password")), undefined);
  assert.equal(withListedChoice({ area: "a" }, params, msg(".area")), undefined, "already there: nothing new to try");
});

test("D108h: a remembered answer never replaces an input's listed choice", () => {
  const mem: ToolMemory = new Map([["kind", "aircraft"]]);
  assert.deepEqual(guessToolArgs({ params: [{ name: "kind", required: true, type: "string", choice: "dams" }] }, mem).args, { kind: "dams" });
});

// An object input with no required parts can be given in two forms: by a name, or by its numbers.
const areaItem = (kind: SeedItem["kind"] = "read"): SeedItem => ({
  name: "Find things in an area",
  kind,
  evidence: [],
  tool: {
    via: "mcp",
    endpoint: "/mcp",
    name: "things_in_area",
    params: [
      {
        name: "area",
        required: true,
        type: "object",
        parts: [
          { name: "place", required: false, type: "string", hint: "Taiwan" },
          { name: "bbox", required: false, type: "array" },
          { name: "lat", required: false, type: "number", min: -90, max: 90 },
          { name: "lon", required: false, type: "number", min: -180, max: 180 },
          { name: "radius_km", required: false, type: "number", min: 0.1, max: 2000 },
        ],
      },
    ],
  },
});

const PLACE_FAILS = "the tool reported an error (The tool failed; try again later)";

/** Answers `placeError` for the name form, and `numbers` for anything else. */
const areaClient = (placeError: string, numbers: Awaited<ReturnType<ToolClient["call"]>>): { client: ToolClient; calls: unknown[] } => {
  const calls: unknown[] = [];
  return {
    calls,
    client: {
      origin: "http://x",
      async call(_w, step) {
        calls.push(step.args);
        const area = (step.args as { area?: { place?: string } } | undefined)?.area;
        return area?.place !== undefined ? { ok: false, error: placeError } : numbers;
      },
    },
  };
};

test("D108h: when the name form of an object input fails, tryTool makes one more call with all its number parts, remembered values first", async () => {
  const a = areaClient(PLACE_FAILS, { ok: true, data: { items: [{ id: "t1" }] } });
  const mem: ToolMemory = new Map([["lat", 10.5], ["lon", 20.25]]);
  const r = await tryTool(a.client, areaItem(), mem);
  const numbers = { area: { lat: 10.5, lon: 20.25, radius_km: 1000.05 } };
  assert.deepEqual(a.calls, [{ area: { place: "Taiwan" } }, numbers]);
  assert.deepEqual(r.way?.steps[0]?.args, numbers);
  assert.deepEqual(r.data, { items: [{ id: "t1" }] });
});

test("D108h: with nothing remembered the number form uses the middle of each range", async () => {
  const a = areaClient(PLACE_FAILS, { ok: true, data: { items: [{ id: "t1" }] } });
  const r = await tryTool(a.client, areaItem());
  const numbers = { area: { lat: 0, lon: 0, radius_km: 1000.05 } };
  assert.deepEqual(a.calls, [{ area: { place: "Taiwan" } }, numbers]);
  assert.deepEqual(r.way?.steps[0]?.args, numbers);
});

test("D108h: when the number form fails too, there are 2 calls in total, no way, and the latest error is the reason", async () => {
  const latest = "the tool reported an error (The second form failed as well)";
  const a = areaClient(PLACE_FAILS, { ok: false, error: latest });
  const r = await tryTool(a.client, areaItem());
  assert.equal(a.calls.length, 2);
  assert.equal(r.way, undefined);
  assert.equal(r.why, latest);
});

test("D108h: a transport failure does not try the other form of an object input", async () => {
  for (const error of ["the app did not answer within 6 seconds", "the app answered 500"]) {
    const a = areaClient(error, { ok: true, data: { items: [] } });
    const r = await tryTool(a.client, areaItem());
    assert.deepEqual(a.calls, [{ area: { place: "Taiwan" } }], error);
    assert.equal(r.way, undefined, error);
    assert.equal(r.why, error);
  }
});

test("D108h: a change tool with an object input of two forms is never called", async () => {
  const a = areaClient(PLACE_FAILS, { ok: true, data: {} });
  await tryTool(a.client, areaItem("change"));
  assert.equal(a.calls.length, 0);
});
