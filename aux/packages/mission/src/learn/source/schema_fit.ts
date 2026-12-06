// R134 SRC-2 (R135): an app command's inputSchema (from the code, so often odd or half parsed) made usable, then checked by pi-schema.
// Design: docs/design/2026-12-06-r134-use-source-code.md (section 3.4: "inputs from the schema").
// The clean-up is a port of Hermes Agent (MIT, Nous Research) tools/mcp_tool_schema.py _normalize_mcp_input_schema with
// tools/schema_sanitizer.py strip_nullable_unions: definitions -> $defs, nullable unions collapsed, missing type/properties
// repaired, `required` pruned. Validation and coercion are pi-schema's CoercingValidator (compile, as tools/src/registry.ts does):
// no validator of our own. @trellis/mission has no pi-schema dependency, so the copy @trellis/tools installs is imported by path.

import { compile } from "../../../../tools/node_modules/@earendil-works/pi-schema/dist/index.js";

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const MAX_DEPTH = 12;

function clean(node: unknown, depth: number): unknown {
  if (depth > MAX_DEPTH) return {};
  if (Array.isArray(node)) return node.map((x) => clean(x, depth + 1));
  if (!isObj(node)) return node;
  // the source parser leaves {$ref: "someJsName"} for a value written as a variable: that says nothing about the input
  if (typeof node["$ref"] === "string" && !(node["$ref"] as string).startsWith("#/")) return {};
  let out: Obj = {};
  for (const [k, v] of Object.entries(node)) {
    if (k === "$schema" || k === "$id") continue;
    const key = k === "definitions" ? "$defs" : k;
    if (key === "properties" || key === "$defs") out[key] = isObj(v) ? Object.fromEntries(Object.entries(v).map(([n, s]) => [n, isObj(s) ? clean(s, depth + 1) : {}])) : {};
    else if (key === "enum" || key === "const" || key === "default" || key === "examples") out[key] = v;
    else if (key === "$ref") out[key] = (v as string).replace(/^#\/definitions\//, "#/$defs/");
    else out[key] = clean(v, depth + 1);
  }
  // MCP / Pydantic optional fields: anyOf [X, null] -> X (nullable)
  for (const union of ["anyOf", "oneOf"]) {
    const list = out[union];
    if (!Array.isArray(list)) continue;
    const rest = list.filter((x) => !(isObj(x) && x["type"] === "null"));
    if (rest.length === 1 && rest.length !== list.length && isObj(rest[0])) {
      const { [union]: _union, ...outer } = out;
      out = { ...outer, ...rest[0], nullable: true };
    }
  }
  if (Array.isArray(out["type"])) {
    const types = (out["type"] as unknown[]).filter((t) => t !== "null");
    if (types.length === 1) out = { ...out, type: types[0], nullable: true };
  }
  // object shape repair
  if (out["type"] === undefined && (isObj(out["properties"]) || Array.isArray(out["required"]))) out["type"] = "object";
  if (out["type"] === "object") {
    if (!isObj(out["properties"])) out["properties"] = {};
    if (out["required"] !== undefined) {
      const props = out["properties"] as Obj;
      const required = Array.isArray(out["required"]) ? out["required"].filter((n): n is string => typeof n === "string" && n in props) : [];
      if (required.length > 0) out["required"] = required;
      else delete out["required"];
    }
  }
  return out;
}

/** A tool's input schema as one clean object schema. */
export function normalizeInputSchema(schema: unknown): Obj {
  const out = isObj(schema) ? (clean(schema, 0) as Obj) : {};
  if (out["type"] !== "object") out["type"] = "object";
  if (!isObj(out["properties"])) out["properties"] = {};
  return out;
}

/** pi-schema over the cleaned schema: coerces arguments towards it ("3" -> 3). Undefined when the schema cannot be compiled. */
export function inputFit(schema: unknown): { coerce(args: Obj): Obj } | undefined {
  try {
    const validator = compile(normalizeInputSchema(schema), { coerce: true });
    return {
      coerce(args) {
        try {
          const out = validator.coerce(args);
          return isObj(out) ? out : args;
        } catch {
          return args;
        }
      },
    };
  } catch {
    return undefined;
  }
}
