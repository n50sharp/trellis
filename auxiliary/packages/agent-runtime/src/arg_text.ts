// v1.4.7 nc5 (docs/v1.4.7/README.md): a list or object a model sends as text reaches the tool as a list or object.
// Without this an object as text is refused, and a list as text passes pi's check as ONE item holding the raw text.
// Text is decoded only where the tool's own schema wants a list or object and takes no text there, and only when the
// whole text is valid JSON of that kind; everything else stays as sent. Idea: NVIDIA NOCA argument_repair.py.
import type { Registry } from "@trellis/tools";

type Schema = Record<string, unknown>;

const record = (v: unknown): v is Schema => v !== null && typeof v === "object" && !Array.isArray(v);
const kindOf = (v: unknown): string => (v === null ? "null" : Array.isArray(v) ? "array" : typeof v);

/** The schema a local `$ref` ("#/$defs/Point") names, else undefined. */
function refTarget(root: unknown, ref: string): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let at = root;
  for (const part of ref.slice(2).split("/")) at = record(at) ? at[part.replace(/~1/g, "/").replace(/~0/g, "~")] : undefined;
  return at;
}

/** The schemas a value at one place may match. `{}` stands for "anything": whatever cannot be told takes text. */
function choices(schema: unknown, root: unknown, seen: ReadonlySet<string> = new Set()): Schema[] {
  if (schema === false) return [];
  if (!record(schema)) return [{}];
  const ref = schema.$ref;
  if (typeof ref === "string") return seen.has(ref) ? [{}] : choices(refTarget(root, ref), root, new Set([...seen, ref]));
  const union = schema.anyOf ?? schema.oneOf;
  if (schema.type === undefined && Array.isArray(union)) return union.flatMap((s) => choices(s, root, seen));
  return [schema];
}

function takes(s: Schema, kind: string): boolean {
  if (s.type !== undefined) return [s.type].flat().includes(kind);
  if ("const" in s) return kindOf(s.const) === kind;
  if (Array.isArray(s.enum)) return s.enum.some((v) => kindOf(v) === kind);
  return true;
}

/** The schema of item `i` of a list (a tuple names its first items one by one). */
function itemSchema(s: Schema, i: number): unknown {
  const tuple = Array.isArray(s.prefixItems) ? s.prefixItems : Array.isArray(s.items) ? s.items : undefined;
  if (tuple && i < tuple.length) return tuple[i];
  return Array.isArray(s.items) ? s.additionalItems : s.items;
}

const declared = (s: Schema, key: string): boolean => record(s.properties) && Object.hasOwn(s.properties, key);

/** The schema of `key` in an object. */
function keySchema(s: Schema, key: string): unknown {
  if (declared(s, key)) return (s.properties as Schema)[key];
  return s.patternProperties === undefined ? s.additionalProperties : {};
}

/** `value` with the text decoded at this place and below; the same value when there is none. `paths` gets each decoded place. */
function decodeAt(value: unknown, schemas: readonly unknown[], root: unknown, path: readonly string[], paths: string[]): unknown {
  const open = schemas.flatMap((s) => choices(s, root));
  let v = value;
  if (typeof v === "string") {
    if (open.some((s) => takes(s, "string"))) return value;
    let parsed: unknown;
    try {
      parsed = JSON.parse(v);
    } catch {
      return value;
    }
    const kind = kindOf(parsed);
    if ((kind !== "array" && kind !== "object") || !open.some((s) => takes(s, kind))) return value;
    paths.push(path.join(".") || "root");
    v = parsed;
  }
  if (Array.isArray(v)) {
    const lists = open.filter((s) => takes(s, "array"));
    const items = v.map((item, i) => decodeAt(item, lists.map((s) => itemSchema(s, i)), root, [...path, String(i)], paths));
    return items.some((item, i) => item !== (v as unknown[])[i]) ? items : v;
  }
  if (!record(v)) return v;
  const objects = open.filter((s) => takes(s, "object"));
  let changed = false;
  const entries = Object.entries(v).map(([key, item]) => {
    // a key the schema does not name is the model's own content: the log says "*"
    const name = objects.some((s) => declared(s, key)) ? key : "*";
    const next = decodeAt(item, objects.map((s) => keySchema(s, key)), root, [...path, name], paths);
    changed ||= next !== item;
    return [key, next] as const;
  });
  return changed ? Object.fromEntries(entries) : v;
}

/** A call's arguments as the tool gets them: the same object when nothing was text that had to be a list or object. */
export function decodeArgText(tool: string, schema: unknown, args: unknown): unknown {
  const paths: string[] = [];
  const out = decodeAt(args, [schema], schema, [], paths);
  if (paths.length > 0) console.error(JSON.stringify({ level: "info", msg: "tool argument sent as text was decoded", tool, paths }));
  return out;
}

/**
 * The registry whose agent tools decode such text in pi's `prepareArguments`: it runs before pi's argument check, so the
 * check, `beforeToolCall`, the core's approval and the run all see the same value. The reply stays as the model sent it.
 */
export function decodingRegistry(registry: Registry): Registry {
  const build = registry.toAgentTools.bind(registry);
  registry.toAgentTools = async (ctx, toolsets) => {
    const tools = await build(ctx, toolsets);
    // `tool.parameters` is read at call time: a computer_use tool's schema follows the turn's model
    for (const tool of tools) tool.prepareArguments = (args) => decodeArgText(tool.name, tool.parameters, args) as never;
    return tools;
  };
  return registry;
}
