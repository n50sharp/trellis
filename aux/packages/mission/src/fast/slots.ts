// Fast path slot filling for learned R75 ops and R72 skills (R76, CHANGELOG R76).
// Pure module: never imports agent-runtime, never calls JEV directly, and never invents a slot value.
// Every filled value comes strictly from the owner's message, the op's own enum, the op's last 5
// successful runs, or the machine/app names on screen.

export type SlotValue = string | number | boolean;

export interface SlotParam {
  type?: "string" | "number" | "integer" | "boolean";
  description?: string;
  required?: boolean;
  default?: SlotValue;
  enum?: readonly (string | number)[];
  example?: SlotValue;
}

export interface SlotOp {
  name: string;
  description: string;
  params?: Readonly<Record<string, SlotParam>>;
  slots?: Readonly<Record<string, SlotParam>>;
}

export interface OnScreenContext {
  machines?: readonly string[];
  apps?: readonly string[];
}

export interface FastOption {
  id: string;
  description: string;
}

export interface FastIds {
  mission_id?: string;
  task_id?: string;
  job_id?: string;
}

export interface FastChooseInput {
  use: "route" | "monitor" | "slot";
  state: Record<string, unknown>;
  options: readonly FastOption[];
  question: string;
  ids?: FastIds;
}

export interface FastChoice {
  pick: string;
  confidence: number;
  margin: number;
  model: string;
  ms: number;
  mode: "shadow" | "on";
}

export interface FastFallback {
  fallback: string;
}

export type FastChooseFn = (input: FastChooseInput) => Promise<FastChoice | FastFallback>;

export interface SlotCandidates {
  message: string;
  general: readonly SlotValue[];
  bySlot: Readonly<Record<string, readonly SlotValue[]>>;
}

export interface FillSlotsOptions {
  floor?: number;
  ids?: FastIds;
}

export interface FillSlotsNeedBigModel {
  need_big_model: true;
  slot: string;
}

export type FillSlotsResult = Record<string, SlotValue> | FillSlotsNeedBigModel;

const DEFAULT_FLOOR = 0.85;
const MAX_RECENT_RUNS = 5;
/** JEV allows at most 255 options; fast.ts reserves 1 for "none" and we reserve 1 for "missing". */
const MAX_CANDIDATES_PER_SLOT = 253;
const MISSING_ID = "missing";

const ISO_DATE_RE = /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?\b/g;
const SLASH_DATE_RE = /\b(?:\d{4}\/\d{1,2}\/\d{1,2}|\d{1,2}\/\d{1,2}\/\d{2,4})\b/g;
const MONTH_NAME = "(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)";
const MONTH_DATE_RE = new RegExp(`\\b(?:${MONTH_NAME}\\s+\\d{1,2}(?:,\\s*\\d{4})?|\\d{1,2}\\s+${MONTH_NAME}(?:\\s+\\d{4})?)\\b`, "g");
const NUMBER_RE = /(?<![A-Za-z0-9_.-])-?\d+(?:\.\d+)?(?![A-Za-z0-9_.-])/g;
const QUOTED_RE = /(?<![A-Za-z0-9_])(["'`\u201c\u2018])((?:\\.|(?!\1).)+?)\1|[\u201c]([^\u201d]+)[\u201d]|[\u2018]([^\u2019]+)[\u2019]/g;
const CAP_PHRASE_RE = /\b[A-Z][A-Za-z0-9_-]*(?:\s+[A-Z][A-Za-z0-9_-]*)+\b/g;
const CAP_WORD_RE = /\b[A-Z][A-Za-z0-9_-]*\b/g;

function pushUnique(target: SlotValue[], seen: Set<string>, value: unknown): void {
  if (typeof value !== "string" && typeof value !== "number" && typeof value !== "boolean") return;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return;
    value = trimmed;
  } else if (typeof value === "number" && !Number.isFinite(value)) {
    return;
  }
  const key = `${typeof value}:${String(value)}`;
  if (seen.has(key)) return;
  seen.add(key);
  target.push(value);
}

function extractMessageCandidates(message: string): SlotValue[] {
  const out: SlotValue[] = [];
  const seen = new Set<string>();
  if (typeof message !== "string" || !message.trim()) return out;

  for (const m of message.matchAll(QUOTED_RE)) {
    const inner = m[2] ?? m[3] ?? m[4];
    if (inner) pushUnique(out, seen, inner);
  }
  for (const m of message.matchAll(ISO_DATE_RE)) pushUnique(out, seen, m[0]);
  for (const m of message.matchAll(SLASH_DATE_RE)) pushUnique(out, seen, m[0]);
  for (const m of message.matchAll(MONTH_DATE_RE)) pushUnique(out, seen, m[0]);
  for (const m of message.matchAll(NUMBER_RE)) {
    const num = Number(m[0]);
    if (Number.isFinite(num)) pushUnique(out, seen, num);
  }
  for (const m of message.matchAll(CAP_PHRASE_RE)) pushUnique(out, seen, m[0]);
  for (const m of message.matchAll(CAP_WORD_RE)) pushUnique(out, seen, m[0]);

  return out;
}

function declaredSlots(op: SlotOp): Record<string, SlotParam> {
  return { ...(op.params ?? {}), ...(op.slots ?? {}) };
}

/**
 * Gathers candidate slot values from the owner's message (numbers, dates, quoted text, capitalised words),
 * the op's own enum values, the op's last 5 successful runs, and machine/app names on screen.
 */
export function collectCandidates(
  message: string,
  op: SlotOp,
  recent: readonly Record<string, unknown>[] = [],
  onScreen: OnScreenContext = {},
): SlotCandidates {
  const general: SlotValue[] = [];
  const generalSeen = new Set<string>();

  for (const v of extractMessageCandidates(message)) {
    pushUnique(general, generalSeen, v);
  }
  for (const m of onScreen.machines ?? []) {
    pushUnique(general, generalSeen, m);
  }
  for (const a of onScreen.apps ?? []) {
    pushUnique(general, generalSeen, a);
  }

  const bySlot: Record<string, SlotValue[]> = {};
  const slotSeen = new Map<string, Set<string>>();
  const ensureSlot = (slot: string): { list: SlotValue[]; seen: Set<string> } => {
    let list = bySlot[slot];
    let seen = slotSeen.get(slot);
    if (!list || !seen) {
      list = [];
      seen = new Set<string>();
      bySlot[slot] = list;
      slotSeen.set(slot, seen);
    }
    return { list, seen };
  };

  for (const [slot, param] of Object.entries(declaredSlots(op))) {
    if (Array.isArray(param.enum)) {
      const { list, seen } = ensureSlot(slot);
      for (const v of param.enum) pushUnique(list, seen, v);
    }
  }

  for (const run of recent.slice(-MAX_RECENT_RUNS)) {
    if (!run || typeof run !== "object") continue;
    for (const [slot, val] of Object.entries(run)) {
      const { list, seen } = ensureSlot(slot);
      pushUnique(list, seen, val);
    }
  }

  return {
    message: typeof message === "string" ? message : "",
    general,
    bySlot,
  };
}

function coerceForParam(value: SlotValue, param: SlotParam): SlotValue | undefined {
  if (param.enum && param.enum.length > 0) {
    return param.enum.includes(value as string | number) ? value : undefined;
  }
  switch (param.type) {
    case "number":
    case "integer": {
      const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
      if (!Number.isFinite(n)) return undefined;
      if (param.type === "integer" && !Number.isInteger(n)) return undefined;
      return n;
    }
    case "boolean": {
      if (typeof value === "boolean") return value;
      if (value === "true") return true;
      if (value === "false") return false;
      return undefined;
    }
    case "string":
      return typeof value === "string" ? value : String(value);
    default:
      return value;
  }
}

function candidatesForSlot(slot: string, param: SlotParam, candidates: SlotCandidates): SlotValue[] {
  const out: SlotValue[] = [];
  const seen = new Set<string>();

  if (Array.isArray(param.enum) && param.enum.length > 0) {
    for (const v of param.enum) pushUnique(out, seen, v);
    return out.slice(0, MAX_CANDIDATES_PER_SLOT);
  }

  const raw = [...(candidates.bySlot[slot] ?? []), ...candidates.general];
  for (const v of raw) {
    const coerced = coerceForParam(v, param);
    if (coerced !== undefined) pushUnique(out, seen, coerced);
    if (out.length >= MAX_CANDIDATES_PER_SLOT) break;
  }
  return out;
}

/**
 * Fills each required slot of a learned op via one `decide` call over that slot's candidates plus 'missing'.
 * Learned R72 skills with no slots return `{}` without calling `decide`.
 * Never returns a value outside the candidate list.
 */
export async function fillSlots(
  op: SlotOp,
  candidates: SlotCandidates,
  decide: FastChooseFn,
  options: FillSlotsOptions = {},
): Promise<FillSlotsResult> {
  const decl = declaredSlots(op);
  const required = Object.entries(decl).filter(([, p]) => p.required === true);
  if (required.length === 0) return {};

  const floor = options.floor ?? DEFAULT_FLOOR;
  const filled: Record<string, SlotValue> = {};

  for (const [slot, param] of required) {
    const list = candidatesForSlot(slot, param, candidates);
    if (list.length === 0) {
      return { need_big_model: true, slot };
    }

    const byId = new Map<string, SlotValue>();
    const fastOptions: FastOption[] = list.map((val, idx) => {
      const id = `c${idx}`;
      byId.set(id, val);
      return { id, description: String(val) };
    });
    fastOptions.push({
      id: MISSING_ID,
      description: "The value is missing or not clearly stated.",
    });

    const desc = param.description ? ` (${param.description})` : "";
    const input: FastChooseInput = {
      use: "slot",
      state: {
        op: op.name,
        description: op.description,
        slot,
        message: candidates.message,
      },
      options: fastOptions,
      question: `Choose the value for required slot "${slot}"${desc} of "${op.name}".`,
      ...(options.ids ? { ids: options.ids } : {}),
    };

    let res: FastChoice | FastFallback;
    try {
      res = await decide(input);
    } catch {
      return { need_big_model: true, slot };
    }

    if ("fallback" in res) {
      return { need_big_model: true, slot };
    }
    if (typeof res.confidence !== "number" || res.confidence < floor) {
      return { need_big_model: true, slot };
    }
    if (res.pick === MISSING_ID || !byId.has(res.pick)) {
      return { need_big_model: true, slot };
    }

    filled[slot] = byId.get(res.pick)!;
  }

  return filled;
}
