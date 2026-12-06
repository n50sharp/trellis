// R112b (Kheira v1.0.4, CHANGELOG R112): skills get blanks automatically from recorded typed values and address
// values (never passwords or secrets); runs fill them by name, or fall back to the recorded example and say so.

import { directParams, isSecretOrUnstable } from "./direct.ts";
import { secretField, secretText } from "./redact.ts";
import type { DirectParam, DirectWay, LearnedSkillData, LearnedSkillInfo, LearnStep, SkillInput } from "./types.ts";

const TOGGLE_VALUE = /^(1|0|true|false|on|off|yes|no)$/i;
const SECRET_PARAM_KEY = /token|secret|passw|auth|session|signature|apikey|api_key|[_-]key$|^key$|^sig$|^t$|^ts$|^_$|nonce|csrf/i;
const UNSTABLE_VAL = (v: string): boolean => /\d{10,}/.test(v) || v.length > 64 || /[0-9a-f]{24,}/i.test(v);

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inferInputName(clues: { targetName?: string; paramKey?: string; skillName?: string; value: string }): string {
  const target = clues.targetName ?? "";
  const key = clues.paramKey ?? "";
  const skill = clues.skillName ?? "";
  const combined = `${target} ${key} ${skill}`.toLowerCase();

  if (/\b(callsign|call\s*sign|tail|flight(\s*(number|no|id|code))?)\b/.test(combined)) return "callsign";
  if (/\b(place|location|airport|city|country|address|destination|origin|station|port|region|area|zone|spot|map)\b/.test(combined)) return "place";
  if (/^(go\s+to|fly\s+to|zoom\s+to|center\s+on|pan\s+to|navigate\s+to)\b/i.test(skill.trim())) return "place";

  const named = /\b(order|ticket|invoice|case|item|user|username|account|customer|name|email|phone|code|number|count|limit|days|minutes|hours)\b/.exec(combined);
  if (named) return named[1]!;

  if (key && /^[a-z][a-z0-9_]{1,20}$/i.test(key) && !/^(q|s|v|p)$/i.test(key)) {
    return key.toLowerCase();
  }
  if (/\b(search|find|filter|query|look\s*up)\b/.test(combined)) return "query";
  if (/^\d+(\.\d+)?$/.test(clues.value.trim())) return "number";
  return "value";
}

function uniqueName(base: string, used: Set<string>): string {
  if (!used.has(base)) {
    used.add(base);
    return base;
  }
  let n = 2;
  while (used.has(`${base}${n}`)) n++;
  const name = `${base}${n}`;
  used.add(name);
  return name;
}

function applyBlankToName(name: string, inputName: string, example: string): string {
  if (name.includes(`[${inputName}]`)) return name;
  const ex = example.trim();
  if (ex) {
    // Replace the recorded value in the skill name when it appears as a distinct token/phrase
    const re = new RegExp(`(^|[^a-zA-Z0-9])(${escapeRe(ex)})(?=$|[^a-zA-Z0-9])`, "i");
    if (re.test(name)) return name.replace(re, `$1[${inputName}]`);
  }
  // If the skill name already mentions the input's noun (e.g. "Find an order by number"), keep the title readable
  if (new RegExp(`\\b${escapeRe(inputName)}\\b`, "i").test(name)) return name;
  // If the skill name ends with a preposition or is a short search/go-to verb, append [inputName]
  if (/\b(to|for|by|on|in|at|from)\s*$/i.test(name.trim())) return `${name.trim()} [${inputName}]`;
  return name;
}

function extractUrlParams(rawUrl: string): Array<{ key: string; value: string }> {
  const out: Array<{ key: string; value: string }> = [];
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return out;
  }
  for (const [k, v] of u.searchParams.entries()) {
    out.push({ key: k, value: v });
  }
  if (u.hash.includes("?")) {
    const q = u.hash.slice(u.hash.indexOf("?") + 1);
    for (const [k, v] of new URLSearchParams(q).entries()) {
      out.push({ key: k, value: v });
    }
  }
  return out;
}

/**
 * R112b: derives inputs (blanks) from recorded type steps and address values, and puts `[blank]` into the skill's
 * name (and goal.text when it matched the name). Never turns a password or secret into an input.
 */
export function applySkillBlanks(data: LearnedSkillData): LearnedSkillData {
  const inputs: SkillInput[] = [];
  const byExample = new Map<string, SkillInput>();
  const usedNames = new Set<string>();
  let nextName = data.name;

  const addCandidate = (exampleRaw: string, source: "type" | "address", clues: { targetName?: string; paramKey?: string }): void => {
    const example = exampleRaw.trim();
    if (!example) return;
    if (secretText(exampleRaw)) return;
    const existing = byExample.get(exampleRaw) ?? byExample.get(example);
    if (existing) {
      nextName = applyBlankToName(nextName, existing.name, exampleRaw);
      return;
    }
    const base = inferInputName({ ...clues, skillName: data.name, value: example });
    const name = uniqueName(base, usedNames);
    const inp: SkillInput = { name, example: exampleRaw, source };
    inputs.push(inp);
    byExample.set(exampleRaw, inp);
    byExample.set(example, inp);
    nextName = applyBlankToName(nextName, name, exampleRaw);
  };

  for (const step of data.steps) {
    if (step.kind !== "type") continue;
    if (step.secret) continue;
    if (step.target && secretField(step.target)) continue;
    if (typeof step.text !== "string" || step.text.trim() === "") continue;
    addCandidate(step.text, "type", { targetName: step.target?.name });
  }

  // Address values from direct way (only if not a boolean/toggle switch)
  if (data.direct) {
    for (const p of directParams(data.direct)) {
      if (p.value === null || p.value.trim() === "") continue;
      const val = safeDecode(p.value);
      const isToggle = Boolean(data.goal?.end) && TOGGLE_VALUE.test(val.trim());
      if (!isToggle && !SECRET_PARAM_KEY.test(p.key) && !isSecretOrUnstable(p.key, val) && !UNSTABLE_VAL(val)) {
        addCandidate(val, "address", { paramKey: p.key });
      }
    }
  }

  // Address values from navigate steps
  for (const step of data.steps) {
    if (step.kind !== "navigate") continue;
    for (const { key, value } of extractUrlParams(step.url)) {
      if (!value.trim() || TOGGLE_VALUE.test(value.trim())) continue;
      if (SECRET_PARAM_KEY.test(key) || UNSTABLE_VAL(value)) continue;
      addCandidate(value, "address", { paramKey: key });
    }
  }

  const nextGoal = data.goal
    ? { ...data.goal, ...(data.goal.text === data.name ? { text: nextName } : {}) }
    : undefined;

  return {
    ...data,
    name: nextName,
    ...(nextGoal ? { goal: nextGoal } : {}),
    ...(inputs.length > 0 ? { inputs } : {}),
  };
}

/** R119: puts the blanks an objective brings itself (the [item] picked from a list) in front of the blanks found in typed text and addresses. */
export function withObjectiveInputs(data: LearnedSkillData, own: SkillInput[] | undefined): LearnedSkillData {
  if (!own?.length) return data;
  const mine = new Set(own.map((i) => i.name));
  const rest = (data.inputs ?? []).filter((i) => !mine.has(i.name) && !own.some((m) => m.example === i.example));
  return { ...data, inputs: [...own, ...rest] };
}

/**
 * R119: a click that picks an item by its name clicks the item a run is given: the step's target takes the input's value
 * (the recorded point is dropped, so a missing item is reported, never clicked at its old spot).
 */
export function substituteTarget(step: LearnStep, inputs: SkillInput[] | undefined, values: Map<string, string>): LearnStep {
  if ((step.kind !== "click" && step.kind !== "select") || !inputs?.length) return step;
  const inp = inputs.find((i) => i.source === "item" && i.example.trim() !== "" && i.example.trim().toLowerCase() === step.target.name.trim().toLowerCase());
  const next = inp ? values.get(inp.name) : undefined;
  return next === undefined || next === inp!.example ? step : { ...step, target: { ...step.target, name: next } };
}

/** Resolves run-time inputs by name; missing inputs fall back to the skill's recorded example. */
export function resolveSkillInputs(
  inputs: SkillInput[] | undefined,
  given: Record<string, string> | undefined,
): { values: Map<string, string>; usedExamples: SkillInput[] } {
  const values = new Map<string, string>();
  const usedExamples: SkillInput[] = [];
  for (const inp of inputs ?? []) {
    const raw = given?.[inp.name];
    if (typeof raw === "string" && raw !== "") {
      values.set(inp.name, raw);
    } else {
      values.set(inp.name, inp.example);
      usedExamples.push(inp);
    }
  }
  return { values, usedExamples };
}

/** Substitutes a recorded example text with the resolved input value when it matches an input's example. */
export function substituteText(text: string, inputs: SkillInput[] | undefined, values: Map<string, string>): string {
  for (const inp of inputs ?? []) {
    if (inp.example === text) return values.get(inp.name) ?? text;
  }
  return text;
}

function substituteDirectParam(p: DirectParam, inputs: SkillInput[] | undefined, values: Map<string, string>): DirectParam {
  if (p.value === null) return p;
  const decoded = safeDecode(p.value);
  for (const inp of inputs ?? []) {
    if (inp.example === p.value || inp.example === decoded) {
      const next = values.get(inp.name) ?? inp.example;
      const encoded = /[&#=?%\s]/.test(next) || p.value !== decoded ? encodeURIComponent(next) : next;
      return { ...p, value: encoded };
    }
  }
  return p;
}

/** Substitutes direct-way values (primary and any `also` params) when they match an input's example. */
export function substituteDirect(way: DirectWay, inputs: SkillInput[] | undefined, values: Map<string, string>): DirectWay {
  const first = substituteDirectParam(way, inputs, values);
  if (!way.also?.length) return first;
  return { ...first, also: way.also.map((p) => substituteDirectParam(p, inputs, values)) };
}

/** Substitutes query/hash parameter values in a navigate URL when they match an input's example. */
export function substituteUrl(rawUrl: string, inputs: SkillInput[] | undefined, values: Map<string, string>): string {
  if (!inputs?.length) return rawUrl;
  let u: URL;
  try {
    u = new URL(rawUrl);
  } catch {
    return rawUrl;
  }
  for (const [k, v] of u.searchParams.entries()) {
    for (const inp of inputs) {
      if (inp.example === v) {
        u.searchParams.set(k, values.get(inp.name) ?? inp.example);
        break;
      }
    }
  }
  if (u.hash.includes("?")) {
    const idx = u.hash.indexOf("?");
    const prefix = u.hash.slice(0, idx + 1);
    const params = new URLSearchParams(u.hash.slice(idx + 1));
    for (const [k, v] of params.entries()) {
      for (const inp of inputs) {
        if (inp.example === v) {
          params.set(k, values.get(inp.name) ?? inp.example);
          break;
        }
      }
    }
    u.hash = `${prefix}${params.toString()}`;
  }
  return u.toString();
}

/** Reconstructs the unblanked name (e.g. "Go to Changi" from "Go to [place]") for backward-compatible skill lookup. */
export function unblankName(name: string, inputs: SkillInput[] | undefined): string {
  let out = name;
  for (const inp of inputs ?? []) {
    out = out.replace(`[${inp.name}]`, inp.example);
  }
  return out;
}

/**
 * Formats learned skills into the planner's app-card skill list (`AppAbilities.skills`).
 * R134 SRC-3 (design section 5): a skill whose first way is an app command (`data.tool`; replay is tool > address > clicks) is listed
 * first and its goal ends with "(command)", so a mission step picks "list aircraft in an area" over moving the map. The name is never
 * changed (the planner looks skills up by it). The order inside each group is kept. The array passed in is put in the same order, in
 * place, because a caller pairs the card with its list by position (LearnService.plannerAbilities reads `all[i]!.data.test`).
 */
export function plannerSkillCard(
  skills: Array<{ info: LearnedSkillInfo; data: LearnedSkillData }>,
  appOrigin?: string,
): Array<{ name: string; inputs: string[]; goal: string }> {
  const isCommand = (s: { data: LearnedSkillData }): boolean => (s.data.tool?.steps.length ?? 0) > 0;
  const ordered = [...skills.filter(isCommand), ...skills.filter((s) => !isCommand(s))];
  if (ordered.some((s, i) => s !== skills[i])) skills.splice(0, skills.length, ...ordered);
  return skills
    .filter((s) => !appOrigin || s.info.app.origin === appOrigin)
    .map((s) => ({
      name: s.info.name,
      inputs: (s.info.inputs ?? []).map((i) => i.name),
      goal: `${s.data.goal?.text ?? s.info.name}${isCommand(s) ? " (command)" : ""}`,
    }));
}
