// Card validation in plain words (docs/v1.3.0/mission-cards-design.md sections 2.2, 2.3, and 8.6; item MC1 slice S1).

import { appFor, originOf, type AppRecord } from "../plan/parse.ts";
import { MODES, type Mode } from "../trust/modes.ts";
import { asRecord, optStr } from "../util/coerce.ts";
import {
  APP_WHERES,
  DEFAULT_CARD_LIMITS,
  GATE_CHECKS,
  type AppWhere,
  type CardApp,
  type CardGate,
  type CardInformation,
  type CardLimits,
  type GateCheck,
  type MissionCard,
} from "./types.ts";

export interface ValidateCardContext {
  apps: AppRecord[];
  cardNo?: number;
}

export type ValidateCardResult = { ok: true; card: MissionCard } | { ok: false; error: string };

const ABBREV_RE = /\b(?:e\.g|i\.e|vs|etc|approx|dr|mr|mrs|ms)\./gi;
const EXTRA_SENTENCE_RE = /[.!?]["')\]]*\s+\S/;
const PLACEHOLDER_RE = /\{([^{}]+)\}/g;

function fail(error: string): ValidateCardResult {
  return { ok: false, error };
}

function isStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((item) => typeof item === "string");
}

function isNonEmptyStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.length > 0 && v.every((item) => typeof item === "string" && item.trim() !== "");
}

function validateObjective(raw: unknown, inputs: Record<string, unknown>): string | { error: string } {
  const objective = optStr(raw)?.trim();
  if (!objective) return { error: "Objective must be a non-empty sentence" };
  if (/[\r\n]/.test(objective)) return { error: "Objective must be one sentence on a single line" };
  const stripped = objective.replace(ABBREV_RE, (m) => m.slice(0, -1));
  if (EXTRA_SENTENCE_RE.test(stripped)) {
    return { error: "Objective must be a single sentence" };
  }
  for (const match of objective.matchAll(PLACEHOLDER_RE)) {
    const key = match[1]!.trim();
    const hasKey = Object.prototype.hasOwnProperty.call(inputs, key);
    const val = hasKey ? inputs[key] : undefined;
    const emptyStr = typeof val === "string" && val.trim() === "";
    if (!hasKey || val === undefined || val === null || emptyStr) {
      return { error: `Objective uses {${key}} which has no value in information.inputs` };
    }
  }
  return objective;
}

function matchesMissionApp(missionApps: AppRecord[], cardApp: CardApp): AppRecord | undefined {
  const byOrigin = cardApp.origin && originOf(cardApp.origin) !== null ? appFor(missionApps, cardApp.origin) : undefined;
  const matched = byOrigin ?? appFor(missionApps, cardApp.app_id);
  if (!matched) return undefined;
  if (typeof matched === "object") {
    if (matched.source !== cardApp.source) return undefined;
    const cardOrigin = cardApp.origin ? originOf(cardApp.origin) : null;
    const missionOrigin = matched.origin ? originOf(matched.origin) : null;
    if (cardOrigin && missionOrigin && cardOrigin !== missionOrigin) return undefined;
  } else if (cardApp.source !== "web") {
    return undefined;
  }
  return matched;
}

function validateApps(raw: unknown, missionApps: AppRecord[]): CardApp[] | { error: string } {
  if (!Array.isArray(raw)) return { error: "apps must be a list" };
  const out: CardApp[] = [];
  for (const [i, item] of raw.entries()) {
    const rec = asRecord(item);
    if (!rec) return { error: `App ${i + 1} must be an object` };
    const app_id = optStr(rec.app_id)?.trim();
    if (!app_id) return { error: `App ${i + 1} needs an app_id` };
    if (rec.source !== "web" && rec.source !== "desktop") {
      return { error: `App "${app_id}" source must be web or desktop` };
    }
    if (!APP_WHERES.includes(rec.where as AppWhere)) {
      return { error: `App "${app_id}" where must be attached_tab, canvas, or either` };
    }
    if (typeof rec.owner_tab_rules !== "boolean") {
      return { error: `App "${app_id}" owner_tab_rules must be true or false` };
    }
    if (rec.origin !== undefined && typeof rec.origin !== "string") {
      return { error: `App "${app_id}" origin must be text` };
    }
    if (rec.command !== undefined && typeof rec.command !== "string") {
      return { error: `App "${app_id}" command must be text` };
    }
    if (rec.name !== undefined && typeof rec.name !== "string") {
      return { error: `App "${app_id}" name must be text` };
    }
    const app: CardApp = {
      app_id,
      source: rec.source,
      where: rec.where as AppWhere,
      owner_tab_rules: rec.owner_tab_rules,
      ...(rec.origin !== undefined ? { origin: rec.origin } : {}),
      ...(rec.command !== undefined ? { command: rec.command } : {}),
      ...(rec.name !== undefined ? { name: rec.name } : {}),
    };
    if (!matchesMissionApp(missionApps, app)) {
      return { error: `App "${app.name || app.app_id}" is not one of the mission's apps` };
    }
    out.push(app);
  }
  return out;
}

function validateLimits(raw: unknown): CardLimits | { error: string } {
  if (raw === undefined || raw === null) return { ...DEFAULT_CARD_LIMITS };
  const rec = asRecord(raw);
  if (!rec) return { error: "limits must be an object" };
  const out: CardLimits = { ...DEFAULT_CARD_LIMITS };
  for (const key of ["wall_s", "idle_s", "soft_requests"] as const) {
    const val = rec[key];
    if (val === undefined) continue;
    if (typeof val !== "number" || !Number.isFinite(val) || val <= 0) {
      return { error: `limits.${key} must be a positive number` };
    }
    out[key] = val;
  }
  return out;
}

function validateInformation(raw: unknown): CardInformation | { error: string } {
  if (raw === undefined) {
    return { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] };
  }
  const rec = asRecord(raw);
  if (!rec) return { error: "information must be an object" };

  const inputs = rec.inputs === undefined ? {} : asRecord(rec.inputs);
  if (!inputs) return { error: "information.inputs must be an object" };

  const from_cards = rec.from_cards === undefined ? {} : asRecord(rec.from_cards);
  if (!from_cards) return { error: "information.from_cards must be an object" };

  const out: CardInformation = {
    inputs: { ...inputs },
    from_cards: { ...from_cards },
    skills_hint: [],
    learned: [],
    owner_notes: [],
  };
  for (const key of ["skills_hint", "learned", "owner_notes"] as const) {
    const list = rec[key];
    if (list === undefined) continue;
    if (!isStringArray(list)) return { error: `information.${key} must be a list of strings` };
    out[key] = [...list];
  }
  return out;
}

function validateReturns(raw: unknown): Record<string, string> | { error: string } {
  if (raw === undefined) return {};
  const rec = asRecord(raw);
  if (!rec) return { error: "returns must be an object" };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (k.trim() === "" || typeof v !== "string" || v.trim() === "") {
      return { error: `returns field "${k}" must have a non-empty type description` };
    }
    out[k] = v;
  }
  return out;
}

function validateGateFields(
  raw: unknown,
  check: GateCheck,
  id: string,
  returns: Record<string, string>,
): { value: Record<string, string> | string[] | undefined } | { error: string } {
  if (raw === undefined) {
    if (check === "answer") {
      return { error: `Gate "${id}" checks the answer and must list fields from returns` };
    }
    return { value: undefined };
  }

  let fieldNames: string[] = [];
  let normalized: Record<string, string> | string[];
  if (Array.isArray(raw)) {
    if (!isNonEmptyStringArray(raw)) {
      return { error: `Gate "${id}" fields must be a non-empty list of field names` };
    }
    fieldNames = raw;
    normalized = [...raw];
  } else {
    const rec = asRecord(raw);
    if (!rec || Object.keys(rec).length === 0) {
      return { error: `Gate "${id}" fields must name at least one return field` };
    }
    const copy: Record<string, string> = {};
    for (const [k, v] of Object.entries(rec)) {
      if (k.trim() === "" || typeof v !== "string" || v.trim() === "") {
        return { error: `Gate "${id}" field "${k}" must have a type description` };
      }
      copy[k] = v;
      fieldNames.push(k);
    }
    normalized = copy;
  }

  if (check === "answer" || check === "page_matches_answer") {
    for (const name of fieldNames) {
      if (!Object.prototype.hasOwnProperty.call(returns, name)) {
        return { error: `Gate "${id}" checks field "${name}" which is not listed in returns` };
      }
    }
  }
  return { value: normalized };
}

function validateGates(raw: unknown, returns: Record<string, string>): CardGate[] | { error: string } {
  if (!Array.isArray(raw)) return { error: "gates must be a list" };
  if (raw.length < 1 || raw.length > 4) {
    return { error: `A card must have 1 to 4 gates (got ${raw.length})` };
  }
  const seen = new Set<string>();
  const out: CardGate[] = [];
  for (const [i, item] of raw.entries()) {
    const rec = asRecord(item);
    if (!rec) return { error: `Gate ${i + 1} must be an object` };
    const id = optStr(rec.id)?.trim();
    if (!id) return { error: `Gate ${i + 1} needs an id` };
    if (seen.has(id)) return { error: `Gate id "${id}" is duplicated; gate ids must be unique` };
    seen.add(id);

    const says = optStr(rec.says)?.trim();
    if (!says) return { error: `Gate "${id}" needs a plain description in says` };

    if (!GATE_CHECKS.includes(rec.check as GateCheck)) {
      return { error: `Gate "${id}" has an unknown check type` };
    }
    const check = rec.check as GateCheck;

    if (typeof rec.required !== "boolean") {
      return { error: `Gate "${id}" required must be true or false` };
    }

    if (check === "page" && !isNonEmptyStringArray(rec.expect)) {
      return { error: `Gate "${id}" checks the page and needs at least one item in expect` };
    }
    if (rec.expect !== undefined && !isNonEmptyStringArray(rec.expect)) {
      return { error: `Gate "${id}" expect must be a non-empty list of strings` };
    }

    const fieldsRes = validateGateFields(rec.fields, check, id, returns);
    if ("error" in fieldsRes) return fieldsRes;

    out.push({
      id,
      says,
      check,
      ...(rec.expect !== undefined ? { expect: [...(rec.expect as string[])] } : {}),
      ...(fieldsRes.value !== undefined ? { fields: fieldsRes.value } : {}),
      required: rec.required,
    });
  }
  return out;
}

function validateAfter(raw: unknown, cardNo: number): number[] | { error: string } {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return { error: "after must be a list of earlier card numbers" };
  const out: number[] = [];
  for (const item of raw) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item >= cardNo) {
      return {
        error:
          cardNo <= 1
            ? `Card ${cardNo} cannot wait for card ${String(item)} in after because there are no earlier cards`
            : `Card ${cardNo} cannot wait for card ${String(item)} in after; only earlier cards (1 to ${cardNo - 1}) are allowed`,
      };
    }
    out.push(item);
  }
  return out;
}

/** Validates an untrusted MissionCard against the mission's apps and card number. */
export function validateCard(x: unknown, ctx: ValidateCardContext): ValidateCardResult {
  const o = asRecord(x);
  if (!o) return fail("Card must be an object");

  if (o.card_version !== 1) return fail("card_version must be 1");

  const card_id = optStr(o.card_id)?.trim();
  if (!card_id) return fail("card_id is required");

  const mission_id = optStr(o.mission_id)?.trim();
  if (!mission_id) return fail("mission_id is required");

  if (o.mission_name !== undefined && typeof o.mission_name !== "string") {
    return fail("mission_name must be text");
  }
  const mission_name = typeof o.mission_name === "string" ? o.mission_name : "";

  let card_no: number;
  if (ctx.cardNo !== undefined) {
    if (!Number.isInteger(ctx.cardNo) || ctx.cardNo < 1) {
      return fail("Context cardNo must be a positive whole number");
    }
    if (o.card_no !== undefined && o.card_no !== ctx.cardNo) {
      return fail(`card_no (${String(o.card_no)}) does not match card position ${ctx.cardNo}`);
    }
    card_no = ctx.cardNo;
  } else {
    if (typeof o.card_no !== "number" || !Number.isInteger(o.card_no) || o.card_no < 1) {
      return fail("card_no must be a positive whole number");
    }
    card_no = o.card_no;
  }

  if (typeof o.cards !== "number" || !Number.isInteger(o.cards) || o.cards < card_no) {
    return fail(`cards must be a whole number at least ${card_no}`);
  }

  const title = optStr(o.title)?.trim();
  if (!title) return fail("title is required");

  if (o.watch !== undefined && o.watch !== null) {
    return fail("Watches are not supported on cards yet; watch must be null");
  }

  if (!MODES.includes(o.mode as Mode)) {
    return fail(`mode must be one of: ${MODES.join(", ")}`);
  }

  if (typeof o.plan_approved !== "boolean") {
    return fail("plan_approved must be true or false");
  }

  if (o.constraints !== undefined && !isStringArray(o.constraints)) {
    return fail("constraints must be a list of strings");
  }
  const constraints = o.constraints ? [...(o.constraints as string[])] : [];

  const information = validateInformation(o.information);
  if ("error" in information) return fail(information.error);

  const objective = validateObjective(o.objective, information.inputs);
  if (typeof objective !== "string") return fail(objective.error);

  const apps = validateApps(o.apps, ctx.apps);
  if ("error" in apps) return fail(apps.error);

  const limits = validateLimits(o.limits);
  if ("error" in limits) return fail(limits.error);

  const returns = validateReturns(o.returns);
  if ("error" in returns) return fail(returns.error);

  const gates = validateGates(o.gates, returns);
  if ("error" in gates) return fail(gates.error);

  const after = validateAfter(o.after, card_no);
  if ("error" in after) return fail(after.error);

  return {
    ok: true,
    card: {
      card_version: 1,
      card_id,
      mission_id,
      mission_name,
      card_no,
      cards: o.cards,
      title,
      objective,
      apps,
      constraints,
      limits,
      information,
      gates,
      returns,
      watch: null,
      mode: o.mode as Mode,
      plan_approved: o.plan_approved,
      after,
    },
  };
}
