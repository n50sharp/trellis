// Card t_72e96490 (R76, v0.11.2; docs/fast-decisions.md): the CHECK PLAN of a watch job. Owner's words (CHANGELOG R76):
// "tasks that or monitoring jobs that need to be fast". A watch job (chat/work.ts) is today a full agent turn on every tick.
// A plan is written ONCE, when the job is added: the machine's agent names one learned READ op (R75 ops are read-only), the
// field in its answer, and a rule. Then a tick is: run the op, take the field, apply the rule IN CODE (a threshold), or ask
// JEV a typed yes/no about the reduced reading (a "jev" rule, only when fast.json readings = reduced). Any doubt falls back
// to the agent turn. This file is the pure part: strict parsing, the field path, the rule, the reduced reading, the prompt.

export type Cmp = ">" | ">=" | "<" | "<=" | "==" | "!=";
const CMPS: readonly Cmp[] = [">", ">=", "<", "<=", "==", "!="];

export interface PlanRead {
  /** The app's address (its origin), as the learned op is filed. */
  app: string;
  /** The learned read op. */
  op: string;
  /** Plain values only; never a secret. */
  args: Record<string, string | number | boolean>;
}
export interface ThresholdRule {
  kind: "threshold";
  /** The field the rule reads: always the same path as `extract`. */
  field: string;
  cmp: Cmp;
  value: number | string;
  /** The condition must hold this many checks in a row before it counts as met. */
  for_checks: number;
}
export interface JevRule {
  kind: "jev";
  /** A plain yes/no question about the reading. */
  question: string;
}
export interface CheckPlan {
  read: PlanRead;
  /** Where the number or word to watch sits in the op's answer: dots and [n] positions. */
  extract: string;
  rule: ThresholdRule | JevRule;
}

/** A reading: a number, a short status word or a yes/no. Never an object, never a page. */
export type Reading = number | string | boolean;

const OP_NAME = /^[A-Za-z0-9_.:-]{1,64}$/;
const SEGMENT = /^[A-Za-z_][A-Za-z0-9_-]{0,40}$/;
const BANNED = new Set(["__proto__", "constructor", "prototype"]);
const MAX_PATH = 120;
const MAX_FOR_CHECKS = 100;

/** A field path: segments joined by dots, each optionally followed by [n]. Returns its steps or null. */
function pathSteps(path: unknown): Array<string | number> | null {
  if (typeof path !== "string" || !path || path.length > MAX_PATH) return null;
  const steps: Array<string | number> = [];
  for (const part of path.split(".")) {
    const m = /^([^[\]]+)((?:\[\d{1,4}\])*)$/.exec(part);
    if (!m || !SEGMENT.test(m[1]!) || BANNED.has(m[1]!)) return null;
    steps.push(m[1]!);
    for (const idx of m[2]!.matchAll(/\[(\d+)\]/g)) steps.push(Number(idx[1]));
  }
  return steps;
}

function plainArgs(raw: unknown): PlanRead["args"] | null {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== "object" || Array.isArray(raw)) return null;
  const out: PlanRead["args"] = {};
  const entries = Object.entries(raw as Record<string, unknown>);
  if (entries.length > 10) return null;
  for (const [k, v] of entries) {
    if (!SEGMENT.test(k) || BANNED.has(k)) return null;
    if (typeof v === "string") { if (v.length > 200) return null; out[k] = v; }
    else if (typeof v === "number" && Number.isFinite(v)) out[k] = v;
    else if (typeof v === "boolean") out[k] = v;
    else return null;
  }
  return out;
}

/**
 * The plan in the agent's answer, or null for "none", junk or anything the strict check refuses: an op name that is not one
 * word, args that are not plain values, a path that is not a field path, a rule that is not a threshold on THE extracted
 * field or a jev question, a comparison that does not exist. (The op itself is checked against the machine's learned ops, and
 * the field against one real read, by the caller.)
 */
export function parsePlan(raw: string): CheckPlan | null {
  const m = /\{[\s\S]*\}/.exec(raw);
  if (!m) return null;
  let j: Record<string, any>;
  try { j = JSON.parse(m[0]); } catch { return null; }
  if (!j || typeof j !== "object") return null;
  const read = j.read;
  if (!read || typeof read !== "object") return null;
  const app = typeof read.app === "string" ? read.app.trim() : "";
  const op = typeof read.op === "string" ? read.op.trim() : "";
  if (!app || app.length > 300 || /\s/.test(app) || !OP_NAME.test(op)) return null;
  const args = plainArgs(read.args);
  if (!args) return null;
  if (!pathSteps(j.extract)) return null;
  const extract = j.extract as string;
  const r = j.rule;
  if (!r || typeof r !== "object") return null;
  if (r.kind === "jev") {
    const q = typeof r.question === "string" ? r.question.trim() : "";
    if (q.length < 5 || q.length > 300) return null;
    return { read: { app, op, args }, extract, rule: { kind: "jev", question: q } };
  }
  if (r.kind !== "threshold") return null;
  if (r.field !== extract || !CMPS.includes(r.cmp)) return null;
  const numeric = r.cmp !== "==" && r.cmp !== "!=";
  const value = r.value;
  if (typeof value === "number" ? !Number.isFinite(value) : typeof value !== "string" || numeric || !value || value.length > 40) return null;
  const fc = r.for_checks === undefined ? 1 : r.for_checks;
  if (!Number.isInteger(fc) || fc < 1 || fc > MAX_FOR_CHECKS) return null;
  return { read: { app, op, args }, extract, rule: { kind: "threshold", field: extract, cmp: r.cmp, value, for_checks: fc } };
}

/** The reading at `path` in an op's answer; undefined when anything on the way is missing or the end is not a number, word or yes/no. */
export function extractValue(data: unknown, path: string): Reading | undefined {
  const steps = pathSteps(path);
  if (!steps) return undefined;
  let cur: unknown = data;
  for (const s of steps) {
    if (cur === null || typeof cur !== "object") return undefined;
    if (typeof s === "number") {
      if (!Array.isArray(cur) || s >= cur.length) return undefined;
      cur = cur[s];
    } else {
      if (Array.isArray(cur) || !Object.prototype.hasOwnProperty.call(cur, s)) return undefined;
      cur = (cur as Record<string, unknown>)[s];
    }
  }
  if (typeof cur === "number") return Number.isFinite(cur) ? cur : undefined;
  if (typeof cur === "string" || typeof cur === "boolean") return cur;
  return undefined;
}

/** true / false for the rule on this reading; null when the reading cannot be compared (a word where a number is needed). */
export function applyThreshold(rule: ThresholdRule, reading: Reading): boolean | null {
  if (rule.cmp === "==" || rule.cmp === "!=") {
    const same = typeof rule.value === "number" ? asNumber(reading) === rule.value : String(reading) === rule.value;
    if (typeof rule.value === "number" && asNumber(reading) === null) return null;
    return rule.cmp === "==" ? same : !same;
  }
  const n = asNumber(reading);
  if (n === null || typeof rule.value !== "number") return null;
  switch (rule.cmp) {
    case ">": return n > rule.value;
    case ">=": return n >= rule.value;
    case "<": return n < rule.value;
    default: return n <= rule.value;
  }
}

function asNumber(r: Reading): number | null {
  if (typeof r === "number") return r;
  if (typeof r === "string" && /^\s*-?\d+(\.\d+)?\s*$/.test(r)) return Number(r);
  return null;
}

/** What a "jev" rule may send: a number, a yes/no or a short status word (letters, digits, spaces, . _ -). Nothing else. */
export function reduceReading(r: Reading): Reading | null {
  if (typeof r === "number") return Number.isFinite(r) ? r : null;
  if (typeof r === "boolean") return r;
  return /^[A-Za-z0-9 ._-]{1,24}$/.test(r) ? r : null;
}

const CMP_WORDS: Record<Cmp, string> = { ">": "above", ">=": "at least", "<": "below", "<=": "at most", "==": "equal to", "!=": "not" };

/** The owner's plain line: "load one is 9.4, above 8 for 3 checks in a row". */
export function thresholdStatus(rule: ThresholdRule, extract: string, reading: Reading, streak: number): string {
  const label = extract.replace(/\[(\d+)\]/g, ".$1").split(".").join(" ").replace(/[_-]+/g, " ");
  const tail = streak > 1 ? ` for ${streak} checks in a row` : "";
  return `${label} is ${reading}, ${CMP_WORDS[rule.cmp]} ${rule.value}${tail}`;
}

/** The label of a reading, for a jev rule's state. */
export function readingLabel(extract: string): string {
  return extract.replace(/\[(\d+)\]/g, ".$1").split(".").join(" ").replace(/[_-]+/g, " ");
}

/** The one extra agent turn that writes the plan (asked once, when the job is added). */
export function planPrompt(job: { instruction: string; report_when: string }): string {
  return [
    `You took this watch job: ${job.instruction}`,
    `The owner wants to hear when: ${job.report_when}.`,
    "Can ONE of your learned read ops (your app_op tool lists them) tell that in a quick look, with no clicking? If so, name it so the check can run without you.",
    'Answer with ONE JSON object only, or the single word none:',
    '{"read":{"app":"<the app address>","op":"<the learned op name>","args":{}},"extract":"<where the number or word sits in the op answer, like load.one>",',
    ' "rule":{"kind":"threshold","field":"<same as extract>","cmp":">","value":8,"for_checks":3}}',
    'cmp is one of > >= < <= == != ; for_checks is how many checks in a row the condition must hold. If the rule needs judgement a number cannot give, use {"kind":"jev","question":"<a plain yes or no question about the reading>"} instead.',
    "Only use a read op you really have. If none fits, answer none.",
  ].join("\n");
}
