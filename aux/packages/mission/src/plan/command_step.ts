// A mission step done with the app's own command
// instead of clicks on the page. A command is a learned skill whose first way is the app's own tool (learn/tool_way.ts). Nothing here
// names an app.
//   - commandOf / commandHint   way_hint "command:<name>" and the step inputs it carries
//   - commandArgs               the call's arguments: the plan's inputs, "@field" taken from the earlier command's answer, never an
//                               identifier left over from exploring; a place name gets its numbers as a second form
//   - createCommandWay          direct (once step) and watch (one reading per check) over a ToolClient
//   - viewAddress               the app's own address an answer names for showing it (a view link); direct opens it in the
//                               pane, so the owner SEES the answer: in every pane (not only an attached tab or a showing step);
//                               an answer with no link is shown with the app's own show command (a learned read command, fed from the
//                               answer), else the line says it ran in the background
// Reused: Kheira learn/tool_way.ts runToolWay (reads run free, a change asks first) and rememberValues (what one answer says fills the
// next call). The text-to-number/true-false coercion, with the text kept when it does not parse, is ported from Hermes Agent
// tools/arg_coercion.py _coerce_number / _coerce_boolean (MIT, Nous Research).

import { rememberValues, runToolWay, type ToolApproval, type ToolClient, type ToolMemory, type ToolWay } from "../learn/tool_way.ts";
import { ageWords, DEFAULT_STALE_AFTER_S, isOld, stampMs } from "../runner/fresh.ts";
import type { StepPick, StepSkillResult, StepSpec, WatchReading } from "../runner/steps.ts";

export const COMMAND_PREFIX = "command:";
/** The radius used with a place's latitude and longitude when the plan gave none. */
export const PLACE_RADIUS_KM = 30;

export interface StepCommand {
  name: string;
  inputs: Record<string, string>;
}

/**
 * A way_hint as the plan means it. The planner often writes a skill as a JSON *string* ("way_hint":"{\"skill\":\"Go to a place\",
 * \"inputs\":{...}}"), sometimes escaped twice; that string is read as the object it holds. "Agent" / " direct " read as the words.
 * Anything else is returned as it is (and refused by whoever checks it).
 */
export function hintValue(hint: unknown): unknown {
  if (typeof hint !== "string") return hint;
  const t = hint.trim();
  if (/^(direct|agent)$/i.test(t)) return t.toLowerCase();
  if (!t.startsWith("{") || !t.endsWith("}")) return hint;
  for (const body of [t, t.replace(/\\"/g, '"')]) {
    try {
      const v: unknown = JSON.parse(body);
      if (v && typeof v === "object" && !Array.isArray(v)) return v;
    } catch {
      /* try the next reading */
    }
  }
  return hint;
}

/** The command a step's way_hint names: "command:<name>", {skill:"command:<name>",inputs} or {command:"<name>",inputs}. */
export function commandOf(hint0: unknown): StepCommand | undefined {
  const hint = hintValue(hint0);
  const o = hint && typeof hint === "object" && !Array.isArray(hint) ? (hint as Record<string, unknown>) : undefined;
  const text = typeof hint === "string" ? hint : o?.["skill"];
  let name = typeof text === "string" && text.startsWith(COMMAND_PREFIX) ? text.slice(COMMAND_PREFIX.length) : undefined;
  if (name === undefined && typeof o?.["command"] === "string") name = (o["command"] as string).replace(COMMAND_PREFIX, "");
  if (!name?.trim()) return undefined;
  const inputs: Record<string, string> = {};
  const raw = o?.["inputs"];
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      if (typeof v === "string") inputs[k] = v;
      else if (typeof v === "number" || typeof v === "boolean") inputs[k] = String(v);
      // an object input written as a JSON object (not as text) is kept as its JSON text: coerce reads it back as the object
      else if (isObj(v)) inputs[k] = JSON.stringify(v);
    }
  }
  return { name: name.trim(), inputs };
}

/** The way_hint a plan stores for a command (the shape the mission store already keeps for a skill). */
export function commandHint(c: StepCommand): { skill: string; inputs: Record<string, string> } {
  return { skill: `${COMMAND_PREFIX}${c.name}`, inputs: { ...c.inputs } };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The inputs a command takes, as dotted names ("area.lat"), from the arguments it was learned with. */
export function commandInputNames(args: Obj): string[] {
  return Object.entries(args).flatMap(([k, v]) => (isObj(v) ? Object.keys(v).map((s) => `${k}.${s}`) : [k]));
}

const norm = (k: string): string => k.toLowerCase().replace(/[^a-z0-9]/g, "");
/** An argument that names one particular thing by its id. */
const ID_KEY = /^(id|icao24|hex|mmsi)$|_id$|[a-z]Id$/;
/** An argument that names one particular thing: its learned value belongs to whatever was there while exploring, so it is never reused. */
const IDENTITY_KEY = /^(callsign|registration|tail|tail_number|norad.*)$/i;
const identity = (k: string): boolean => ID_KEY.test(k) || IDENTITY_KEY.test(k);
/** An input that names one particular thing (an id, a callsign): its learned value is never offered as a default. */
export const isIdentityKey = identity;
/** A value the planner left as a blank ("<from step 1>", "{place}"), never a JSON object like {"lat":1.36}. */
const BLANK = /^\s*$|^<.*>$|^\{[^:"]+\}$|\bfrom step\b/i;
/**
 * A command hint that can only run on an earlier command's answer: an input written "@field", or an identity
 * input (icao24, id, callsign...) the hint leaves blank or that the skill takes and the hint does not give (commandArgs then asks memory).
 * `taken`: the inputs the skill's command takes, when known.
 */
export function readsEarlierAnswer(inputs: Record<string, string>, taken?: readonly string[]): boolean {
  // a literal value for one identity key is enough: commandArgs skips the other identity keys (namedOne)
  if (Object.entries(inputs).some(([k, v]) => identity(k) && !v.startsWith("@") && !BLANK.test(v))) return false;
  if (Object.entries(inputs).some(([k, v]) => v.startsWith("@") || (identity(k) && BLANK.test(v)))) return true;
  return (taken ?? []).some((k) => identity(k) && !(k in inputs));
}

/** Keys that say where to look: giving one of them replaces the learned place as a whole. */
const LOCATORS = ["place", "bbox", "lat"];

/** The object a plan's text holds: JSON text, also with its quotes escaped (\"lat\"); undefined when it is no JSON object. */
export function objectText(value: string): Obj | undefined {
  if (!value.trim().startsWith("{")) return undefined;
  for (const body of [value, value.replace(/\\"/g, '"')]) {
    try {
      const parsed: unknown = JSON.parse(body);
      if (isObj(parsed)) return parsed;
    } catch {
      // try the next reading; kept as text when none parses
    }
  }
  return undefined;
}

/** Text from a plan as the value the command wants (Hermes arg_coercion: kept as text when it does not parse). */
function coerce(key: string, value: string, learned: unknown): unknown {
  if (typeof learned === "string" || identity(key) || key === "place") return value;
  if (isObj(learned)) {
    const parsed = objectText(value);
    if (parsed) return parsed;
  }
  if (key === "bbox") {
    const parts = value.replace(/[[\]]/g, "").split(",").map(Number);
    return parts.length === 4 && parts.every(Number.isFinite) ? parts : value;
  }
  const low = value.trim().toLowerCase();
  if (low === "true" || low === "false") return low === "true";
  const n = Number(value);
  return value.trim() !== "" && Number.isFinite(n) ? n : value;
}

export interface CommandArgs {
  args: Obj;
  /** The same call with the place's numbers instead of its name; present only when the plan gave both. */
  fallback?: Obj;
  /** Identifiers nothing gave a value for: the call is not made. */
  missing: string[];
  /** Arguments the command does not take, left out of the call (dotted: \"area.lat2\"). */
  dropped?: string[];
}

/** The place words an object argument may carry even when the command was learned with only some of them (a place by name or numbers). */
const PLACE_KEYS = ["place", "bbox", "lat", "lon", "radius_km"];

export function commandArgs(learned: Obj, inputs: Record<string, string>, mem: ToolMemory): CommandArgs {
  const missing: string[] = [];
  const objectKeys = Object.keys(learned).filter((k) => isObj(learned[k]));
  const given: Obj = {};
  for (const [name, raw] of Object.entries(inputs)) {
    if (name === "pick") continue;
    const dot = name.indexOf(".");
    let top = dot > 0 ? name.slice(0, dot) : name;
    let sub = dot > 0 ? name.slice(dot + 1) : undefined;
    // "place" written bare while the command takes it inside one object argument ("area.place")
    if (!sub && !(top in learned) && objectKeys.length === 1 && [...LOCATORS, "lon", "radius_km"].includes(top)) [top, sub] = [objectKeys[0]!, top];
    const key = sub ?? top;
    let value = raw;
    if (value.startsWith("@")) {
      const field = value.slice(1);
      const found = mem.get(norm(field));
      if (found === undefined) {
        missing.push(key);
        continue;
      }
      value = String(found);
    } else if (BLANK.test(value)) continue;
    const was = sub ? (isObj(learned[top]) ? (learned[top] as Obj)[sub] : undefined) : learned[top];
    if (sub) {
      const o = isObj(given[top]) ? (given[top] as Obj) : {};
      o[sub] = coerce(key, value, was);
      given[top] = o;
    } else given[top] = coerce(key, value, was);
  }
  const args: Obj = {};
  const namedOne = Object.keys(given).some(identity);
  for (const [k, v] of Object.entries(learned)) {
    if (k in given) continue;
    if (!identity(k)) {
      args[k] = v;
      continue;
    }
    if (namedOne) continue; // the plan named the thing another way (icao24 instead of callsign)
    const found = mem.get(norm(k)) ?? (ID_KEY.test(k) ? mem.get("id") : undefined);
    if (found === undefined) missing.push(k);
    else args[k] = String(found);
  }
  for (const [k, v] of Object.entries(given)) {
    const old = learned[k];
    args[k] = isObj(v) && isObj(old) && !LOCATORS.some((l) => l in v) ? { ...old, ...v } : v;
  }
  // An argument the command does not take (not in the shape it was learned with, the inputs app_op lists) is dropped and named, never
  // sent: the app refused the whole call (\"arguments.area has unknown property lat2\"). The place words stay (a place by name or numbers).
  const dropped: string[] = [];
  if (Object.keys(learned).length > 0) {
    for (const [k, v] of Object.entries(args)) {
      if (!(k in learned)) {
        // an id the plan names the thing by (icao24 for a command learned with callsign) is how it says which one: kept
        if (!PLACE_KEYS.includes(k) && !identity(k)) {
          dropped.push(k);
          delete args[k];
        }
        continue;
      }
      const shape = learned[k];
      if (!isObj(v) || !isObj(shape) || Object.keys(shape).length === 0) continue;
      const kept: Obj = {};
      for (const [sk, sv] of Object.entries(v)) {
        if (sk in shape || PLACE_KEYS.includes(sk) || identity(sk)) kept[sk] = sv;
        else dropped.push(`${k}.${sk}`);
      }
      args[k] = kept;
    }
  }
  // a place by name and by numbers: the name first, the numbers when the app cannot use the name
  let fallback: Obj | undefined;
  const split = (o: Obj): { byName: Obj; byNumbers: Obj } | undefined => {
    if (o["place"] === undefined || o["lat"] === undefined || o["lon"] === undefined) return undefined;
    const { lat, lon, radius_km, ...byName } = o;
    const { place: _place, bbox: _bbox, ...rest } = byName;
    return { byName, byNumbers: { ...rest, lat, lon, radius_km: radius_km ?? PLACE_RADIUS_KM } };
  };
  const gone = dropped.length > 0 ? { dropped } : {};
  const top = split(args);
  if (top) return { args: top.byName, fallback: top.byNumbers, missing: [...new Set(missing)], ...gone };
  for (const [k, v] of Object.entries(args)) {
    const s = isObj(v) ? split(v) : undefined;
    if (!s) continue;
    fallback = { ...args, [k]: s.byNumbers };
    args[k] = s.byName;
  }
  return { args, ...(fallback ? { fallback } : {}), missing: [...new Set(missing)], ...gone };
}

// ---- reading an answer -------------------------------------------------------------------------------------------------------------

const NAME_FIELDS = ["callsign", "registration", "name", "icao24", "mmsi", "id"];
const text = (v: unknown): string | undefined => ((typeof v === "string" && v.trim() !== "") || typeof v === "number" ? String(v).replace(/\s+/g, " ").trim().slice(0, 60) : undefined);
const labelOf = (row: Obj): string | undefined => NAME_FIELDS.map((f) => text(row[f])).find((v) => v !== undefined);
const isNamed = (row: Obj, target: string): boolean => NAME_FIELDS.some((f) => text(row[f])?.toLowerCase() === target.toLowerCase());
const num = (row: Obj, ...keys: string[]): number | undefined => keys.map((k) => row[k]).find((v): v is number => typeof v === "number" && Number.isFinite(v));
/** The fields of a record that name that one thing (icao24, callsign, id...): what a pick carries to the steps after it. */
const idsOf = (row: Obj): Record<string, string> => Object.fromEntries(Object.entries(row).flatMap(([k, v]) => (identity(k) && text(v) !== undefined ? [[k, text(v)!]] : [])));
/** A remembered key (already normalised) that names one particular thing. */
const NAMES_THING = /id$|^(icao24|hex|mmsi|callsign|registration|tail|tailnumber|name)$|^norad/;
/** What a call on a pane remembers, for a step that follows `pick`: its own ids first, and no id or name of any other thing. */
function memoryFor(m: { mem: ToolMemory; label?: string }, pick: StepPick | undefined): ToolMemory {
  if (!pick) return m.mem;
  const out: ToolMemory = new Map();
  rememberValues(pick.ids, out);
  const same = m.label === pick.name;
  for (const [k, v] of m.mem) if (!out.has(k) && (same || !NAMES_THING.test(k))) out.set(k, v);
  return out;
}
const hasPosition = (row: Obj): boolean => num(row, "lat", "latitude") !== undefined && num(row, "lon", "lng", "longitude") !== undefined;

/** The names under which an empty list means "nothing was found" (any other empty list, such as photos, says nothing about that). */
const MAIN_LIST = /^(rows|results|items|records|points|list|data|features|aircraft|vessels)$/i;

/** The list of things in an answer: the first list of records with a position or a name, else the first list of records. */
function rowsOf(data: unknown): Obj[] | undefined {
  const lists: Obj[][] = [];
  const queue: Array<[string, unknown]> = [["data", data]];
  for (let i = 0; i < queue.length && i < 200; i++) {
    const [key, v] = queue[i]!;
    if (Array.isArray(v)) {
      if (v.every(isObj) && (v.length > 0 || MAIN_LIST.test(key))) lists.push(v as Obj[]);
    } else if (isObj(v)) queue.push(...Object.entries(v).filter(([k]) => k !== "breakdown" && k !== "view"));
  }
  return lists.find((l) => l.some((r) => hasPosition(r) || r["callsign"] !== undefined || r["id"] !== undefined)) ?? lists[0];
}

/** What one record says: position, altitude, climbing or not, speed, time. Values only. */
function describe(row: Obj): string {
  const out: string[] = [];
  if (hasPosition(row)) out.push(`position ${num(row, "lat", "latitude")!.toFixed(4)}, ${num(row, "lon", "lng", "longitude")!.toFixed(4)}`);
  const alt = num(row, "altitude_m", "alt_m", "altitudeM");
  const bare = num(row, "altitude", "alt");
  if (alt !== undefined) out.push(`altitude ${Math.round(alt)} m`);
  else if (bare !== undefined) out.push(`altitude ${Math.round(bare)}`);
  if (row["on_ground"] === true) out.push("on the ground");
  const climb = num(row, "vertical_rate_mps");
  if (climb !== undefined && Math.abs(climb) > 0.5) out.push(climb > 0 ? "climbing" : "descending");
  const speed = num(row, "speed_mps");
  if (speed !== undefined) out.push(`speed ${Math.round(speed)} m/s`);
  const when = stampMs(row["time"] ?? row["timestamp"]);
  if (when !== undefined) out.push(`at ${new Date(when).toISOString().slice(11, 19)}Z`);
  return out.join(", ");
}

/**
 * The plan's choice among the records: "on_ground=false; vertical_rate_mps>0; lowest altitude_m". Every condition must hold;
 * "lowest"/"highest" orders what is left. No rule: the first record that has a callsign, else the first.
 */
export function pickRow(rows: Obj[], pick: string | undefined): Obj | undefined {
  let left = rows;
  let order: { field: string; sign: 1 | -1 } | undefined;
  for (const clause of (pick ?? "").split(/[;,]|\band\b/i).map((c) => c.trim()).filter(Boolean)) {
    const sort = /^(lowest|highest)\s+(\w+)$/i.exec(clause);
    if (sort) {
      order = { field: sort[2]!, sign: sort[1]!.toLowerCase() === "lowest" ? 1 : -1 };
      continue;
    }
    const m = /^(\w+)\s*(!=|>=|<=|==|=|>|<)\s*(.+)$/.exec(clause);
    if (!m) continue;
    const [, field, op, want] = m as unknown as [string, string, string, string];
    left = left.filter((row) => {
      const have = row[field];
      if (have === undefined || have === null) return false;
      const same = String(have).toLowerCase() === want.toLowerCase();
      if (op === "=" || op === "==") return same;
      if (op === "!=") return !same;
      const [a, b] = [Number(have), Number(want)];
      return op === ">" ? a > b : op === "<" ? a < b : op === ">=" ? a >= b : a <= b;
    });
  }
  if (order) {
    const { field, sign } = order;
    return left.filter((r) => num(r, field) !== undefined).sort((a, b) => sign * (num(a, field)! - num(b, field)!))[0] ?? left[0];
  }
  return left.find((r) => r["callsign"]) ?? left[0];
}

// ---- "leaving" is the owner's condition on a pick ----------------------------------------------------------------------------------

/** The radius a pick of something leaving is read again with, once, when nothing near is leaving. */
export const LEAVING_RADIUS_KM = 60;
const AIRCRAFT_WORDS = /\b(?:aircraft|a(?:ir|ero)planes?|planes?|flights?|airliners?|jets?)\b/i;
const LEAVING_WORDS = /\b(?:leaving|departing|departs?|taking off|takes? off)\b/i;
const AIRBORNE_WORDS = /\b(?:airborne|in the air)\b/i;
const ARRIVING_WORDS = /\b(?:arriving|arrives?|landing|lands?)\b/i;
const LEAVING_PLACE = /\b(?:leaving|departing(?: from)?|taking off from)\s+((?:\p{Lu}[\p{L}\d'’.-]*)(?:\s+\p{Lu}[\p{L}\d'’.-]*){0,4})/u;

interface Moving {
  /** A record that can be given as leaving / airborne: not on the ground, not stopped, and (leaving) not descending, as far as it says. */
  fits(row: Obj): boolean;
  /** What is said when no record fits. */
  none: string;
}

/** The condition a step's own words put on the aircraft it takes from a list; undefined when they put none, or the command reads a thing already chosen. */
function movingRule(step: StepSpec, cmd: StepCommand): Moving | undefined {
  const words = [step.instruction, step.goal, step.done_when].join(" ");
  if (readsEarlierAnswer(cmd.inputs) || !AIRCRAFT_WORDS.test(words) || ARRIVING_WORDS.test(words)) return undefined;
  const leaving = LEAVING_WORDS.test(words);
  if (!leaving && !AIRBORNE_WORDS.test(words)) return undefined;
  const place = LEAVING_PLACE.exec(words)?.[1]?.replace(/[.'’-]+$/, "");
  return {
    fits: (row) => row["on_ground"] !== true && !((num(row, "speed_mps") ?? 1) <= 0) && !(leaving && (num(row, "vertical_rate_mps") ?? 1) <= 0),
    none: leaving ? `no aircraft is leaving${place ? ` ${place}` : ""} right now` : "no aircraft is airborne right now",
  };
}

/** The same inputs with the radius widened to LEAVING_RADIUS_KM and read by their numbers; undefined when they give no numbers to widen or are that wide already. */
function widerInputs(inputs: Record<string, string>): Record<string, string> | undefined {
  const lat = Object.keys(inputs).find((k) => /(^|\.)lat$/.test(k));
  if (lat !== undefined) {
    const prefix = lat.slice(0, -3);
    if (Number(inputs[`${prefix}radius_km`] ?? PLACE_RADIUS_KM) >= LEAVING_RADIUS_KM) return undefined;
    const out = { ...inputs, [`${prefix}radius_km`]: String(LEAVING_RADIUS_KM) };
    delete out[`${prefix}place`];
    return out;
  }
  for (const [k, v] of Object.entries(inputs)) {
    const o = objectText(v);
    if (o?.["lat"] === undefined || Number(o["radius_km"] ?? PLACE_RADIUS_KM) >= LEAVING_RADIUS_KM) continue;
    const { place: _place, ...rest } = o;
    return { ...inputs, [k]: JSON.stringify({ ...rest, radius_km: LEAVING_RADIUS_KM }) };
  }
  return undefined;
}

/** The newest record of a series (a track): by its time, else the last one. */
function latest(rows: Obj[]): Obj {
  const when = (r: Obj): number => stampMs(r["time"] ?? r["timestamp"]) ?? 0;
  return rows.reduce((best, r) => (when(r) >= when(best) ? r : best), rows[0]!);
}

function summaryOf(data: unknown, answer: string): string {
  const s = isObj(data) ? text(data["summary"]) : undefined;
  const plain = /^\s*[[{]/.test(answer) ? "" : answer.replace(/\s+/g, " ").trim();
  return (s ?? plain).slice(0, 160);
}

/** The time a record says its data is from: the newest of its time fields (ISO text or epoch). */
const ROW_TIME = /^(time|timestamp|ts|observed_at|as_of|updated_at|fetched_at|last_seen|last_contact|seen_at|position_time)$/i;
function rowStamp(row: Obj): number | undefined {
  let best: number | undefined;
  for (const [k, v] of Object.entries(row)) {
    if (!ROW_TIME.test(k)) continue;
    const ms = stampMs(v);
    if (ms !== undefined && (best === undefined || ms > best)) best = ms;
  }
  return best;
}

/** The time the whole answer says its data is from (observed_at, as_of, fetched_at, updated_at, or a top-level time). */
function answerStamp(data: unknown): number | undefined {
  const layers = isObj(data) ? [data, ...(isObj(data["data"]) ? [data["data"] as Obj] : [])] : [];
  for (const o of layers) {
    const ms = rowStamp(Object.fromEntries(Object.entries(o).filter(([, v]) => !isObj(v) && !Array.isArray(v))));
    if (ms !== undefined) return ms;
  }
  return undefined;
}

/**
 * How old an answer's data is, for an agent that ran the command itself (app_op): the newest and oldest time its records (or, with no
 * records, the answer) carry, and how many records there are with a time. Undefined times: the answer says none.
 */
export function answerAge(data: unknown): { newest?: number; oldest?: number; stamped: number; rows: number } {
  const rows = rowsOf(data) ?? [];
  const whole = answerStamp(data);
  const times = rows.map((r) => rowStamp(r) ?? whole).filter((t): t is number => t !== undefined);
  if (times.length === 0 && whole !== undefined) times.push(whole);
  if (times.length === 0) return { stamped: 0, rows: rows.length };
  return { newest: Math.max(...times), oldest: Math.min(...times), stamped: times.length, rows: rows.length };
}

/** How a pick or a read treats the age of data: `limitS` seconds at `now`; `proven`: only a record with a time that is fresh counts; `avoid`: a thing never taken. */
interface Fresh {
  now: number;
  limitS: number;
  proven?: boolean;
  avoid?: string;
}

interface Seen {
  /** The time the data is from (the record's, else the answer's); absent when the answer says none. */
  at?: number;
  target?: string;
  detail: string;
  /** The record chosen from a list of named things (remembered for the next command). */
  row?: Obj;
  /** True when the answer told something about what was asked. */
  found: boolean;
}

function see(data: unknown, answer: string, pick: string | undefined, target: string | undefined, known: string | undefined, fresh?: Fresh, moving?: Moving): Seen {
  const rows = rowsOf(data);
  let named = rows?.filter((r) => labelOf(r) !== undefined) ?? [];
  if (moving && named.length > 0) {
    named = named.filter(moving.fits);
    if (named.length === 0) return { detail: moving.none, found: false };
  }
  const whole = answerStamp(data);
  const stampOf = (r: Obj): number | undefined => rowStamp(r) ?? whole;
  if (rows && named.length > 0) {
    const same = target && !fresh?.avoid ? named.find((r) => isNamed(r, target)) : undefined;
    // A fresh pick is preferred over an old one (a record with no time at all is not called old, unless only proven fresh counts)
    let pool = named;
    if (!same && fresh) {
      const live = named.filter((r) => (fresh.proven ? stampOf(r) !== undefined : true) && !isOld(stampOf(r), fresh.now, fresh.limitS) && !(fresh.avoid && isNamed(r, fresh.avoid)));
      pool = live.length > 0 || fresh.proven ? live : named;
    }
    const row = same ?? pickRow(pool, pick);
    if (!row) return { detail: `${named.length} answered, none fits ${pick}`, found: false };
    const at = stampOf(row);
    return { ...(at !== undefined ? { at } : {}), target: same ? target! : labelOf(row)!, detail: describe(row) || summaryOf(data, answer), row, found: true };
  }
  const who = target ?? known;
  const one = rows && rows.length > 0 ? latest(rows) : isObj(data) && hasPosition(data) ? data : undefined;
  if (one) {
    const at = stampOf(one);
    return { ...(at !== undefined ? { at } : {}), ...(who ? { target: who } : {}), detail: describe(one) || summaryOf(data, answer), found: true };
  }
  const said = summaryOf(data, answer);
  if (rows) return { detail: said || "the answer lists nothing", found: false };
  const detail = said || JSON.stringify(data ?? "").slice(0, 160);
  return { ...(who ? { target: who } : {}), detail, found: detail !== '""' };
}

// ---- running -----------------------------------------------------------------------------------------------------------------------

/** One command skill, ready to call on a pane. */
export interface CommandTool {
  title: string;
  way: ToolWay;
  client: ToolClient;
  /** Asks the owner before a change; absent: a change is never called. */
  approve?: (ask: ToolApproval) => Promise<boolean>;
}

export interface CommandPorts {
  /** The command skill of the pane's app by skill name or tool name; undefined when there is none. */
  find(pane_id: string, name: string): Promise<CommandTool | undefined>;
  /** Open one of the app's own addresses in the pane (the view an answer links to). Absent: answers are never shown. */
  show?(pane_id: string, url: string): Promise<void>;
  /** The clock data is judged by (tests move it). Default: Date.now. */
  now?: () => number;
  /** Data whose own time is older than this many seconds is not live (default 300). */
  staleAfterS?: number;
  /**
   * The app's own show command (a learned command whose name says it shows, flies to, zooms to or centres on something; "Show in gods
   * eye view"), other than `not` (the command just run). Undefined when the app has none. Only a read is ever run for a view.
   */
  showTool?(pane_id: string, not: string): Promise<CommandTool | undefined>;
}

export interface CommandWay {
  /** The runner's direct way for a once step with a command. `show` (default true; false keeps the view as it is): a view the answer links to is opened in the pane. */
  direct(p: { pane_id: string; step: StepSpec; show?: boolean; pick?: StepPick }): Promise<StepSkillResult>;
  /** One check of a watch step with a command: a read, never a change. `pick`: the thing an earlier step chose; only that one is read. */
  watch(p: { pane_id: string; step: StepSpec; target?: string; pick?: StepPick }): Promise<WatchReading>;
  /**
   * The data a watch reads went old or froze: the find command of the step before is run again (a read, never a change) and a FRESH
   * pick other than `target` is returned, and remembered so the watch reads it from then on. Undefined when there is no earlier find
   * command on this pane, or nothing fresh (a record with a time inside the limit) is listed.
   */
  refresh(p: { pane_id: string; step: StepSpec; target?: string }): Promise<WatchReading | undefined>;
}

type Asked = { status: "done"; data: unknown; text: string; title: string; origin?: string } | { status: "failed" | "needs_input"; message: string };

/** A learned command's name that says it puts something on the app's screen. */
const SHOW_COMMAND = /\b(show\w*|display\w*|fly(?:\s+to)?|go\s+to|zoom\w*|cent(?:er|re)\w*|focus\w*|locate|pan\s+to)\b/i;
export const showCommandName = (name: string): boolean => SHOW_COMMAND.test(name);

/**
 * The inputs that make the show command's call from an answer's values: each argument (or field of an object argument) the answer
 * has a value under (lat, lon, ...) is taken from the answer; the rest keeps what the command was learned with. Empty: the answer holds
 * nothing the command takes, so nothing is shown by guessing.
 */
export function showInputs(args: Record<string, unknown>, mem: ToolMemory): Record<string, string> {
  const out: Record<string, string> = {};
  const has = (k: string): boolean => !identity(k) && mem.has(norm(k));
  for (const [k, v] of Object.entries(args)) {
    if (isObj(v)) for (const sk of Object.keys(v)) if (has(sk)) out[`${k}.${sk}`] = `@${sk}`;
    if (!isObj(v) && has(k)) out[k] = `@${k}`;
  }
  return out;
}

/**
 * The address on the app's own origin that an answer gives for showing it, and that carries a view (a #fragment or ?query):
 * a link field inside a `view` record first, then any `url`/`link`/`href` field, then an address in the answer's text. Undefined when
 * the answer names none (most data answers) or only another site's.
 */
export function viewAddress(data: unknown, text: string, origin: string | undefined): string | undefined {
  let own: string | undefined;
  try {
    own = origin ? new URL(origin).origin : undefined;
  } catch {
    own = undefined;
  }
  if (!own) return undefined;
  const fits = (v: unknown): string | undefined => {
    if (typeof v !== "string") return undefined;
    try {
      const u = new URL(v.replace(/[.,;:!?)\]}]+$/, ""));
      return u.origin === own && (u.hash.length > 1 || u.search.length > 1) ? u.href : undefined;
    } catch {
      return undefined;
    }
  };
  const viewed: unknown[] = [];
  const linked: unknown[] = [];
  const queue: Array<[string, unknown]> = [["", data]];
  for (let i = 0; i < queue.length && i < 200; i++) {
    const [key, v] = queue[i]!;
    if (Array.isArray(v)) continue; // a list of records: their links are each record's, not the answer's
    if (!isObj(v)) continue;
    for (const [k, x] of Object.entries(v)) {
      if (/^(url|link|href)$/i.test(k)) (/^view/i.test(key) ? viewed : linked).push(x);
      else if (isObj(x)) queue.push([k, x]);
    }
  }
  for (const v of [...viewed, ...linked]) {
    const u = fits(v);
    if (u) return u;
  }
  const words = typeof data === "string" ? `${text}\n${data}` : text;
  for (const m of words.matchAll(/https?:\/\/[^\s"'<>`]+/gi)) {
    const u = fits(m[0]);
    if (u) return u;
  }
  return undefined;
}

/** A step that picks, selects or chooses one thing (its words say so), not a step that only lists or reads a list. */
const PICK_STEP = /\b(?:select|pick|choose|identify|spot)\w*\b/i;
export function picksOne(step: Partial<Pick<StepSpec, "instruction" | "goal" | "done_when">>): boolean {
  return PICK_STEP.test([step.instruction, step.goal, step.done_when].filter((x): x is string => typeof x === "string").join(" "));
}

/**
 * An answer's view link that names the picked row (one of its names: callsign, registration, name, icao24, mmsi, id; at least 3
 * characters, with a letter or at least 6 long, as a whole value in the address: \"sel=76d101\"), so opening it shows the pick and not only the area around it.
 */
export function viewNamesRow(url: string, row: Obj): boolean {
  let addr: string;
  try {
    addr = decodeURIComponent(url);
  } catch {
    addr = url;
  }
  const esc = (v: string): string => v.replace(/[.*+?^$()|[\]\\{}]/g, "\\$&");
  return NAME_FIELDS.map((f) => text(row[f])).some((v) => v !== undefined && v.length >= 3 && (/[A-Za-z]/.test(v) || v.length >= 6) && new RegExp("(?:^|[^A-Za-z0-9])" + esc(v) + "(?:$|[^A-Za-z0-9])", "i").test(addr));
}

/**
 * The address that changes ONLY the view of the app already open at `current`: on the same page (origin, path and query) the new
 * link's hash settings are laid over the current ones and every setting the link does not name is kept (God's Eye View keeps its layers in
 * the hash, \"&l=f&lo=f.e.1_k.o.n\"; the show link \"#v=2&lat=..&lon=..\" has none, and opening it as given switched Live Flights off). The
 * result differs from `current` only in its hash, so opening it is a same-document move (no reload). Another page, or a hash that is not
 * key=value settings: `next` as it is.
 */
export function viewOnlyAddress(current: string | undefined, next: string): string {
  let cur: URL;
  let nxt: URL;
  try {
    cur = new URL(current ?? "");
    nxt = new URL(next);
  } catch {
    return next;
  }
  if (cur.origin !== nxt.origin || cur.pathname !== nxt.pathname || (nxt.search && nxt.search !== cur.search)) return next;
  const settings = (h: string): Array<[string, string]> | undefined => {
    const body = h.replace(/^#/, "");
    if (!body) return [];
    const parts = body.split("&");
    if (!parts.every((p) => /^[^=&]+=[^&]*$/.test(p))) return undefined;
    return parts.map((p) => [p.slice(0, p.indexOf("=")), p.slice(p.indexOf("=") + 1)]);
  };
  const was = settings(cur.hash);
  const want = settings(nxt.hash);
  if (!want || want.length === 0) return next;
  const keys = new Set(want.map(([k]) => k));
  const kept = (was ?? []).filter(([k]) => !keys.has(k));
  const hash = [...want, ...kept].map(([k, v]) => `${k}=${v}`).join("&");
  return `${cur.origin}${cur.pathname}${cur.search}#${hash}`;
}

/** Where an answer's data came from and when, when it says so ("source OpenSky, at 08:56:12Z"); words only from the answer. */
function originNote(data: unknown): string {
  const layers = isObj(data) ? [data, ...(isObj(data["data"]) ? [data["data"] as Obj] : [])] : [];
  const field = (re: RegExp): string | undefined => {
    for (const o of layers) for (const [k, v] of Object.entries(o)) if (re.test(k) && typeof v === "string" && v.trim()) return v.trim().slice(0, 40);
    return undefined;
  };
  const source = field(/^(source|provider|feed)$/i);
  const when = field(/^(observed_at|as_of|fetched_at|updated_at)$/i);
  const at = when ? (/T(\d\d:\d\d:\d\d)/.exec(when)?.[1] ? `${/T(\d\d:\d\d:\d\d)/.exec(when)![1]}Z` : when) : undefined;
  return [source ? `source ${source}` : "", at ? `at ${at}` : ""].filter(Boolean).join(", ");
}

export function createCommandWay(ports: CommandPorts): CommandWay {
  /** What the earlier commands on a pane answered. */
  const memory = new Map<string, { mem: ToolMemory; label?: string; find?: StepCommand; moving?: Moving }>();
  const limitS = ports.staleAfterS ?? DEFAULT_STALE_AFTER_S;
  const clock = (): number => ports.now?.() ?? Date.now();
  const of = (pane: string): { mem: ToolMemory; label?: string; find?: StepCommand; moving?: Moving } => {
    let m = memory.get(pane);
    if (!m) {
      if (memory.size >= 50) memory.delete(memory.keys().next().value!);
      memory.set(pane, (m = { mem: new Map() }));
    }
    return m;
  };

  async function call(pane: string, cmd: StepCommand, readsOnly: boolean, pick?: StepPick): Promise<Asked> {
    const tool = await ports.find(pane, cmd.name);
    if (!tool || tool.way.steps.length !== 1) return { status: "failed", message: `this machine has no command "${cmd.name}" for this app` };
    const step = tool.way.steps[0]!;
    if (readsOnly && step.kind !== "read") return { status: "needs_input", message: `"${tool.title}" changes something in the app, so it is never repeated by a watch` };
    const { args, fallback, missing } = commandArgs(step.args, cmd.inputs, memoryFor(of(pane), pick));
    if (missing.length > 0) return { status: "failed", message: `"${tool.title}" needs ${missing.join(", ")} and no earlier answer gave it` };
    const run = (a: Obj) => runToolWay({ ...tool.way, steps: [{ ...step, args: a }] }, { client: tool.client, ...(tool.approve ? { approve: tool.approve } : {}) });
    let r = await run(args);
    if (r.status === "failed" && fallback) r = await run(fallback);
    if (r.status === "declined") return { status: "needs_input", message: r.message };
    if (r.status === "failed") return { status: "failed", message: r.message };
    return { status: "done", data: r.data, text: r.text, title: tool.title, ...(tool.client.origin ? { origin: tool.client.origin } : {}) };
  }

  /**
   * Puts the answer on the app's screen and says how, in words for the chat line (starts with "; "). `shown` is true only when the
   * thing was really put on the screen: for a pick (`row`) that is the app's show command run for the picked row and working, or a view
   * link of the answer that names the picked row (its id or callsign) opened; the answer's own AREA view is never proof of the pick.
   */
  async function showAnswer(pane: string, cmd: StepCommand, a: Extract<Asked, { status: "done" }>, mem: ToolMemory, row?: Obj, target?: string): Promise<{ how: string; shown: boolean }> {
    const failed = (err: unknown, by?: string): string => `; could not show it on the app screen (${by ? `"${by}": ` : ""}${(err instanceof Error ? err.message : String(err)).slice(0, 60)})`;
    const view = ports.show ? viewAddress(a.data, a.text, a.origin) : undefined;
    // For a pick the answer's view opens first only when it names the picked row (a selection link); an area camera waits until the show
    // command was tried
    if (view && (!row || viewNamesRow(view, row))) {
      try {
        await ports.show!(pane, view);
        return { how: "; shown on the app screen", shown: true };
      } catch (err) {
        return { how: failed(err), shown: false };
      }
    }
    const tool = ports.showTool ? await ports.showTool(pane, a.title).catch(() => undefined) : undefined;
    const one = tool && tool.way.steps.length === 1 ? tool.way.steps[0]! : undefined;
    if (tool && one && one.kind === "read" && tool.title !== a.title && tool.title !== cmd.name) {
      const inputs = showInputs(one.args, mem);
      if (Object.keys(inputs).length > 0) {
        const { args, missing } = commandArgs(one.args, inputs, mem);
        if (missing.length === 0) {
          const r = await runToolWay({ ...tool.way, steps: [{ ...one, args }] }, { client: tool.client });
          if (r.status === "done") {
            // The show command's own answer is a view link (\"Show in gods eye view\" hands back http://<app>/#v=2&lat=..): it is opened in the
            // pane, or the map never moves (fixed this for the agent's call; the runner's way only ran the command)
            const link = ports.show ? viewAddress(r.data, r.text ?? "", tool.client.origin) : undefined;
            if (link) {
              try {
                await ports.show!(pane, link);
              } catch (err) {
                return { how: failed(err, tool.title), shown: false };
              }
            }
            return { how: `; shown on the app screen (ran "${tool.title}")`, shown: true };
          }
          return { how: `; could not show it on the app screen ("${tool.title}": ${r.message.slice(0, 60)})`, shown: false };
        }
      }
    }
    // A pick the show command could not put on the screen: the answer's area view still opens for the owner, but it is not the pick
    if (view && row) {
      try {
        await ports.show!(pane, view);
        return { how: `; opened the answer's area view only, ${target ?? "the pick"} itself not shown on the app screen (ran in the background)`, shown: false };
      } catch (err) {
        return { how: failed(err), shown: false };
      }
    }
    return { how: "; ran in the background, nothing shown on the app screen", shown: false };
  }

  return {
    async direct({ pane_id, step, show, pick: followed }) {
      const cmd = step.command;
      if (!cmd) return { status: "failed", message: "this step names no command" };
      let a = await call(pane_id, cmd, false, followed);
      if (a.status !== "done") return { status: a.status, message: a.message };
      const m = of(pane_id);
      const fresh = (): Fresh => ({ now: clock(), limitS });
      const moving = movingRule(step, cmd);
      let seen = see(a.data, a.text, cmd.inputs["pick"], undefined, m.label, fresh(), moving);
      if (!seen.found && moving && rowsOf(a.data)) {
        // nothing near is leaving: one wider read, and then it is said as it is (a parked aircraft is never given as leaving)
        const wider = widerInputs(cmd.inputs);
        const again = wider ? await call(pane_id, { ...cmd, inputs: wider }, false) : undefined;
        if (again?.status === "done") {
          a = again;
          seen = see(a.data, a.text, cmd.inputs["pick"], undefined, m.label, fresh(), moving);
        }
        if (!seen.found && rowsOf(a.data)) {
          const { newest } = answerAge(a.data);
          if (newest !== undefined && isOld(newest, clock(), limitS)) return { status: "needs_agent", stale: ageWords(newest, clock()), message: `"${a.title}": data not current, from ${ageWords(newest, clock())}; not used, done on the app's screen` };
          return { status: "failed", message: moving.none, none: moving.none };
        }
      }
      if (!seen.found) return { status: "failed", message: `"${a.title}" answered but ${seen.detail}` };
      // The pick is old data (the Ryzen run picked QFA2 from data an hour old): look once more for a fresher answer, then say so plainly
      if (isOld(seen.at, clock(), limitS)) {
        const again = await call(pane_id, cmd, false, followed);
        if (again.status === "done") {
          const s2 = see(again.data, again.text, cmd.inputs["pick"], undefined, m.label, fresh(), moving);
          if (s2.found) {
            a = again;
            seen = s2;
          }
        }
      }
      const oldWords = seen.at !== undefined && isOld(seen.at, clock(), limitS) ? ageWords(seen.at, clock()) : undefined;
      // Still old after the second look: the step is NOT done by this answer. Its pick is not remembered (no later step follows it), not posted,
      // not shown; the agent is handed the step and picks from the live screen (Changi run 3 picked QFA2 from a 5-hour-old answer).
      if (oldWords) {
        return { status: "needs_agent", stale: oldWords, message: `"${a.title}": data not current, from ${oldWords}; not used, done on the app's screen` };
      }
      if (seen.row) {
        m.mem = new Map();
        rememberValues(seen.row, m.mem);
        m.label = seen.target!;
        m.find = cmd;
        if (moving) m.moving = moving;
        else delete m.moving;
      } else rememberValues(a.data, m.mem);
      // How many the answer listed and where/when its data is from, so a step's chat line carries the count, source and time
      const listed = seen.row ? (rowsOf(a.data)?.length ?? 0) : 0;
      const notes = [listed > 1 ? `1 of ${listed}` : "", originNote(a.data)].filter(Boolean).join("; ");
      let line = `"${a.title}" answered: ${seen.target ? `${seen.target} ` : ""}${seen.detail}${notes ? ` (${notes})` : ""}`;
      // Open the view the answer links to, so the owner sees it: in every pane, not only an attached tab or a showing step;
      // an answer with no view address is shown with the app's own show command when it has one; otherwise the line says it ran in the background.
      const pick = seen.row && picksOne(step) ? seen.row : undefined;
      const picked = seen.row && seen.target ? { picked: seen.target, pickIds: idsOf(seen.row) } : {};
      const shown = show !== false ? await showAnswer(pane_id, cmd, a, m.mem, pick, seen.target) : { how: "", shown: false };
      line += shown.how;
      // A pick is done by the app's current data naming it AND its show/select call working.
      // only a show that really put the PICKED row on the screen confirms it; a show that failed, an area view,
      // or "ran in the background, nothing shown" leaves the step not confirmed (the line says why; the pick stays remembered for the follow
      // step, and the runner goes its normal not-confirmed way: the agent, one more try, the owner's question)
      // (`picked` kept without `confirmed`: a map that merely sits over the place is never taken as this step's proof)
      if (pick && !shown.shown) return { status: "done", message: line, ...picked };
      // A pick out of a current list, shown by the app's show command, is the step's evidence (a canvas-only map shows no text for it);
      // a step that only lists or reads (no pick words) is done by the answer itself
      return { status: "done", message: line, confirmed: line, ...picked };
    },
    async watch({ pane_id, step, target, pick }) {
      const cmd = step.command;
      if (!cmd) return { readable: false, detail: "this step names no command" };
      const a = await call(pane_id, cmd, true, pick);
      if (a.status !== "done") return { readable: false, detail: a.message };
      // a list that no longer holds the pick is not read as some other thing in it
      const named = pick && target ? (rowsOf(a.data)?.filter((r) => labelOf(r) !== undefined) ?? []) : [];
      if (named.length > 0 && !named.some((r) => [target!, ...Object.values(pick!.ids)].some((v) => isNamed(r, v)))) return { readable: false, detail: `${target} is not in what "${a.title}" answered` };
      const seen = see(a.data, a.text, cmd.inputs["pick"], target, of(pane_id).label);
      return { readable: seen.found, ...(seen.target ? { target: seen.target } : {}), detail: seen.detail, ...(seen.at !== undefined ? { at_ms: seen.at } : {}) };
    },
    async refresh({ pane_id, target }) {
      const m = of(pane_id);
      const find = m.find;
      if (!find) return undefined;
      const a = await call(pane_id, find, true);
      if (a.status !== "done") return undefined;
      const seen = see(a.data, a.text, find.inputs["pick"], undefined, undefined, { now: clock(), limitS, proven: true, ...(target ? { avoid: target } : {}) }, m.moving);
      if (!seen.found || !seen.row || seen.at === undefined || isOld(seen.at, clock(), limitS)) return undefined;
      m.mem = new Map();
      rememberValues(seen.row, m.mem);
      m.label = seen.target!;
      return { readable: true, target: seen.target!, detail: seen.detail, at_ms: seen.at };
    },
  };
}
