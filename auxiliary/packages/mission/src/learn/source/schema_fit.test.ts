// SRC-2: MCP input schemas are cleaned (as Hermes does) and arguments are coerced to fit them.
import assert from "node:assert/strict";
import { test } from "node:test";
import { inputFit, normalizeInputSchema } from "./schema_fit.ts";

const PLAIN = { type: "object", properties: { limit: { type: "integer" } }, required: ["limit"] };
type Obj = { type?: unknown; properties?: Record<string, Record<string, unknown>>; required?: unknown };
const norm = (s: unknown): Obj => normalizeInputSchema(s) as Obj;

test("a plain MCP JSON Schema compiles and coerces, with or without $schema", () => {
  for (const schema of [PLAIN, { $schema: "http://json-schema.org/draft-07/schema#", ...PLAIN }]) {
    const fit = inputFit(schema);
    assert.ok(fit, "the schema compiles");
    assert.deepEqual(fit.coerce({ limit: "3" }), { limit: 3 });
  }
});

test("a nullable anyOf is collapsed to the non-null branch", () => {
  const out = norm({ type: "object", properties: { q: { anyOf: [{ type: "string" }, { type: "null" }] } } });
  assert.equal(out.properties?.["q"]?.["type"], "string");
  assert.equal(out.properties?.["q"]?.["anyOf"], undefined);
});

test("a missing type or properties is repaired", () => {
  const noType = norm({ properties: { a: { type: "string" } } });
  assert.equal(noType.type, "object");
  assert.equal(noType.properties?.["a"]?.["type"], "string");
  assert.deepEqual(norm({ type: "object" }).properties, {});
  for (const empty of [undefined, null, {}]) {
    const out = norm(empty);
    assert.equal(out.type, "object");
    assert.deepEqual(out.properties, {});
  }
});

test("required is pruned to the known properties", () => {
  const out = norm({ type: "object", properties: { a: { type: "string" } }, required: ["a", "ghost"] });
  assert.deepEqual(out.required, ["a"]);
});

test("an unparsed $ref left by the source parser does not break compile", () => {
  const schema = { type: "object", properties: { limit: { type: "integer" }, area: { $ref: "someJsIdentifier" } } };
  let fit: ReturnType<typeof inputFit>;
  assert.doesNotThrow(() => {
    fit = inputFit(schema);
  });
  assert.ok(fit!, "the schema still compiles");
  assert.equal(fit!.coerce({ limit: "3" })["limit"], 3);
  assert.doesNotThrow(() => inputFit({ $ref: "someJsIdentifier" }));
});
