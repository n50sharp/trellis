// v1.4.7 nc5 (docs/v1.4.7/README.md): a list or object a model sends as text reaches the tool as a list or object, only
// where the tool's own schema wants one and takes no text there. Each case runs what pi does: decode, then its argument check.
import assert from "node:assert/strict";
import { test } from "node:test";
import { validateToolArguments } from "@earendil-works/pi-ai";
import * as built from "@earendil-works/pi-schema";
import { decodeArgText } from "./arg_text.ts";

const POINT = { type: "object", properties: { x: { type: "number" }, y: { type: "number" } }, required: ["x", "y"] };
const STRINGS = { type: "array", items: { type: "string" } };
const obj = (properties: Record<string, unknown>, more: Record<string, unknown> = {}) => ({ type: "object", properties, ...more });

/** decode, with the log lines it wrote. */
function decode(schema: unknown, args: unknown): { out: unknown; log: string[] } {
  const log: string[] = [];
  const real = console.error;
  console.error = (line: unknown) => void log.push(String(line));
  try {
    return { out: decodeArgText("t", schema, args), log };
  } finally {
    console.error = real;
  }
}

/** What the tool gets: decode, then pi's argument check. */
const reaches = (schema: unknown, args: unknown): unknown =>
  validateToolArguments({ name: "t", description: "", parameters: schema as never }, { type: "toolCall", id: "1", name: "t", arguments: decode(schema, args).out as never });

/** Nothing is decoded: the very same object goes on, with no log line. */
function untouched(schema: unknown, args: unknown): void {
  const { out, log } = decode(schema, args);
  assert.equal(out, args);
  assert.deepEqual(log, []);
}

test("an object sent as text reaches the tool as an object", () => {
  assert.deepEqual(reaches(obj({ point: POINT }), { point: '{"x":1,"y":2}' }), { point: { x: 1, y: 2 } });
});

test("a list sent as text reaches the tool as that list, not as one item holding the text", () => {
  assert.deepEqual(reaches(obj({ steps: STRINGS }), { steps: '["a","b"]' }), { steps: ["a", "b"] });
});

test("nested: text inside a list, inside an object, inside decoded text", () => {
  const schema = obj({ edits: { type: "array", items: obj({ at: POINT, tags: STRINGS }) } });
  const want = { edits: [{ at: { x: 1, y: 2 }, tags: ["k"] }] };
  assert.deepEqual(reaches(schema, { edits: [{ at: '{"x":1,"y":2}', tags: '["k"]' }] }), want);
  assert.deepEqual(reaches(schema, { edits: JSON.stringify([{ at: '{"x":1,"y":2}', tags: ["k"] }]) }), want);
  assert.deepEqual(reaches(schema, { edits: ['{"at":{"x":1,"y":2},"tags":["k"]}'] }), want);
});

test("the schema shapes of our tools and MCP servers: nullable, union, $ref, tuple, map, arguments as one text", () => {
  assert.deepEqual(reaches(obj({ s: { anyOf: [STRINGS, { type: "null" }] } }), { s: '["a"]' }), { s: ["a"] });
  assert.deepEqual(reaches(obj({ p: { oneOf: [POINT, STRINGS] } }), { p: '["a"]' }), { p: ["a"] });
  const withDefs = obj({ p: { $ref: "#/$defs/Point" } }, { $defs: { Point: POINT } });
  assert.deepEqual(reaches(withDefs, { p: '{"x":1,"y":2}' }), { p: { x: 1, y: 2 } });
  assert.deepEqual(reaches(obj({ t: { type: "array", prefixItems: [POINT, { type: "string" }] } }), { t: ['{"x":1,"y":2}', "[1]"] }), { t: [{ x: 1, y: 2 }, "[1]"] });
  assert.deepEqual(reaches(obj({ m: { type: "object", additionalProperties: STRINGS } }), { m: { k: '["a"]' } }), { m: { k: ["a"] } });
  assert.deepEqual(reaches(obj({ point: POINT }), '{"point":{"x":1,"y":2}}'), { point: { x: 1, y: 2 } });
});

test("schemas made by our builders: closed objects, a tagged union, a tuple", () => {
  const schema = built.obj({
    steps: built.opt(built.arr(built.str())),
    act: built.union([built.obj({ kind: built.lit("tap"), at: built.tuple([built.num(), built.num()]) }), built.obj({ kind: built.lit("say"), text: built.str() })]),
  });
  assert.deepEqual(reaches(schema, { steps: '["a"]', act: '{"kind":"say","text":"[1]"}' }), { steps: ["a"], act: { kind: "say", text: "[1]" } });
  // only one branch of the union has `at`: the other is closed, so it does not leave text open there
  assert.deepEqual(reaches(schema, { act: { kind: "tap", at: "[1,2]" } }), { act: { kind: "tap", at: [1, 2] } });
});

test("text that only looks like JSON stays text in a text field", () => {
  const schema = obj({ content: { type: "string" }, names: STRINGS, kind: { enum: ["[1]", "b"] }, mark: { const: "{}" } });
  untouched(schema, { content: '{"a":1}', names: ["[1]", '{"a":1}'], kind: "[1]", mark: "{}" });
});

test("a field that allows both text and a list or object stays as sent", () => {
  untouched(obj({ a: { type: ["string", "array"] } }), { a: '["a"]' });
  untouched(obj({ a: { anyOf: [{ type: "string" }, POINT] } }), { a: '{"x":1,"y":2}' });
  untouched(obj({ a: { oneOf: [STRINGS, { anyOf: [{ type: "string" }, { type: "null" }] }] } }), { a: '["a"]' });
  // not pinned to a type: text is allowed there
  untouched(obj({ a: {}, b: { properties: { x: { type: "number" } } } }), { a: '["a"]', b: '{"x":1}' });
  untouched(obj({}), { extra: '["a"]' });
  untouched(obj({ a: { $ref: "#/$defs/none" } }), { a: '["a"]' });
  // one branch of a union leaves the key open
  untouched({ anyOf: [obj({ k: STRINGS }), obj({ other: { type: "string" } })] }, { k: '["a"]' });
});

test("broken JSON, JSON of another kind and text around JSON stay as sent", () => {
  const schema = obj({ p: POINT, s: STRINGS });
  for (const p of ['{"x":1,"y":2', '["a"]', '"text"', "5", "null", '{"x":1} and more', "", "```json\n{}\n```"]) untouched(schema, { p });
  for (const s of ['["a",', '{"a":1}', "a, b"]) untouched(schema, { s });
  untouched(schema, { p: { x: 1, y: 2 }, s: ["a"] });
});

test("the log names the tool and the path of each decoded value, never its content", () => {
  const schema = obj({ edits: { type: "array", items: obj({ at: POINT }) }, env: { type: "object", additionalProperties: STRINGS } });
  const { log } = decode(schema, { edits: [{ at: '{"x":41,"y":42}' }], env: { "hush-key": '["hush-value"]' } });
  assert.equal(log.length, 1);
  assert.deepEqual(JSON.parse(log[0]!), { level: "info", msg: "tool argument sent as text was decoded", tool: "t", paths: ["edits.0.at", "env.*"] });
});
