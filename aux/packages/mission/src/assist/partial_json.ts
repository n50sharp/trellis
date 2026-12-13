// The lenient JSON readers for agent replies (moved out of assist.ts, v1.2.0 N23): the helper's answer (extractJson), its
// reply while it is still being written (readPartialReply), and the object scan the planner's reader (plan/turn.ts) shares.

/** Index of the "}" closing the object that opens at `start` (string and escape aware), or -1. */
export function balancedEnd(s: string, start: number): number {
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < s.length; i++) {
    const c = s[i]!;
    if (inStr) {
      if (esc) esc = false;
      else if (c === "\\") esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

/** Every balanced {...} in `body` that parses, in order of its "{" (a stray brace in prose is skipped). */
export function* jsonObjects(body: string): Generator<unknown> {
  for (let a = body.indexOf("{"); a >= 0; a = body.indexOf("{", a + 1)) {
    const b = balancedEnd(body, a);
    if (b < 0) continue;
    try {
      yield JSON.parse(body.slice(a, b + 1)) as unknown;
    } catch {
      // not an object we can read: try the next "{"
    }
  }
}

/** The FIRST balanced JSON object with a string "say"; whatever the model wrote after it (an echoed prompt, stray text) is ignored. */
export function extractJson(text: string): unknown {
  const fence = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  for (const v of jsonObjects(fence ? fence[1]! : text)) if (typeof (v as { say?: unknown }).say === "string") return v;
  throw new Error("no JSON object in the answer");
}

const ESCAPES: Record<string, string> = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t" };

/** The JSON string that starts after the quote at `from - 1`, decoded as far as it has come (a half escape or half emoji is held back). */
function readString(s: string, from: number): { text: string; end: number; closed: boolean } {
  let text = "";
  for (let i = from; i < s.length; i++) {
    const c = s[i]!;
    if (c === '"') return { text, end: i, closed: true };
    if (c !== "\\") {
      text += c;
      continue;
    }
    const e = s[i + 1];
    if (e === undefined) break;
    if (e !== "u") {
      text += ESCAPES[e] ?? e;
      i += 1;
      continue;
    }
    const hex = s.slice(i + 2, i + 6);
    if (hex.length < 4) break;
    text += String.fromCharCode(parseInt(hex, 16) || 0);
    i += 5;
  }
  return { text: text.replace(/[\uD800-\uDBFF]$/, ""), end: s.length, closed: false };
}

/**
 * Reads a reply that is still being written. `say` is the top-level "say" string as far as it has come; `acts` is true
 * once a top-level pane_act / take_work object has started (that reply is a step, not an answer).
 */
export function readPartialReply(raw: string): { say: string; acts: boolean } {
  const out = { say: "", acts: false };
  let depth = 0;
  let key = "";
  let value = false; // at depth 1: after the ":" of `key`
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i]!;
    if (depth === 0 && c !== "{") continue;
    if (c === '"') {
      const s = readString(raw, i + 1);
      if (depth === 1) {
        if (!value) key = s.text;
        else if (key === "say") out.say = s.text;
        value = false;
      }
      i = s.end;
    } else if (c === "{" || c === "[") {
      if (depth === 1 && value && c === "{" && (key === "pane_act" || key === "take_work")) out.acts = true;
      value = false;
      depth++;
    } else if (c === "}" || c === "]") {
      // like extractJson: the first object that has a say is the reply
      if (--depth === 0 && (out.say || out.acts)) break;
    } else if (depth === 1 && c === ":") value = true;
    else if (depth === 1 && c === ",") value = false;
  }
  return out;
}
