// Rule-based recall planning for automatic recall in a turn (no model call).
// Specification references:
// - docs/78-v110-design.md section 1 M3 points 1-3 (follow-up queries, past episodes), 6.1 and 6.9 "C6"
//   (9 Dec: the model rewrite is dropped; rules only in the turn; everything else is background work)
// Reuse (ported, translated to TypeScript):
// - mnemosyne core/query_intent.py classify_intent + INTENT_PATTERNS (regex intent classes, score 0.3 + 0.15/match)
//   -> classifyIntent; Kheira adds episode phrases ("what did we decide", "which day").
// - mnemosyne core/temporal_parser.py parse_nl_date / extract_temporal / _resolve_relative_day (ISO, US/EU and
//   named-month dates, today/yesterday, this/last/next <weekday>, bare weekday, this/last/next week|month|year,
//   "N units ago", recently) -> extractTemporal, which also turns the date into a [from, to] day window.
// - D1 (v1.1.1 M8, research/v1.1-memory-skills/05-v1.1.1-design.md D1): "what was true on <date>" -> as_of on
//   memory.recall (extractAsOf: "on <date>", "back on <date>", "as of <date>", "what was ... in <month>", "back in
//   <month>"); the date forms are parseNlDate's plus "5 Dec". Rules only, no model.
// - Hermes plugins/memory/query_rewrite.py is NOT used: it is a model call, and the turn makes none for recall.

/** R200 F3 (docs/ux/v112/r200-chat-speed.md section 3, F3): automatic recall may take this long; a slower one is skipped. */
export const RECALL_LIMIT_MS = 800;

/** R200 F3: what recall looks at: the owner's own words when the caller sent them (turn.run recall_text), else the whole text. */
export function recallTextOf(params: { text: string; recall_text?: unknown }): string {
  const own = typeof params.recall_text === "string" ? params.recall_text.trim() : "";
  return own !== "" ? own : params.text;
}

/** A prompt shorter than this is treated as a follow-up of the previous turn. */
export const FOLLOW_UP_MAX_CHARS = 60;
/** How much of the previous user text goes into the expanded query. */
export const PREV_HEAD_CHARS = 200;
/** Past episodes (capsules) allowed in the top k: 1, or 2 when the prompt asks about a time. */
export const MAX_CAPSULES = 1;
export const MAX_CAPSULES_TEMPORAL = 2;

const LEANS_ON_PREVIOUS = /\b(it|its|that|this|those|these|them|they|there|again|same|above|previous|before)\b/i;

/** A follow-up: a short prompt, or one that leans on the previous turn (it, that, again, the same). */
export function isFollowUp(text: string): boolean {
  const t = text.trim();
  if (t.length === 0) return false;
  return t.length < FOLLOW_UP_MAX_CHARS || LEANS_ON_PREVIOUS.test(t);
}

/** The head of a text on a word boundary, at most n characters. */
function head(text: string, n: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= n) return t;
  const cut = t.slice(0, n);
  const sp = cut.lastIndexOf(" ");
  return sp > n / 2 ? cut.slice(0, sp) : cut;
}

/** Second query for a follow-up: previous user text head + the current prompt. Null when not a follow-up. */
export function expandFollowUp(text: string, prevUserText: string | undefined): string | null {
  if (!isFollowUp(text)) return null;
  const prev = prevUserText === undefined ? "" : head(prevUserText, PREV_HEAD_CHARS);
  if (prev.length === 0) return null;
  const cur = text.trim();
  if (prev === cur) return null;
  return `${prev} ${cur}`;
}

// ---- query intent (mnemosyne core/query_intent.py) -----------------------------------------------------------------

export type IntentCategory = "temporal" | "factual" | "entity" | "preference" | "procedural" | "general";

export interface QueryIntent {
  category: IntentCategory;
  confidence: number;
  signals: IntentCategory[];
  /** The prompt asks about a time or a past episode (a temporal pattern matched or a date was found). */
  temporal: boolean;
}

const INTENT_PATTERNS: Array<[IntentCategory, RegExp[]]> = [
  [
    "temporal",
    [
      /\b(when|last|yesterday|today|tomorrow|ago|before|after|since|until|during|recently|lately)\b/,
      /\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/,
      /\b(january|february|march|april|may|june|july|august|september|october|november|december)\b/,
      /\b\d{4}-\d{2}-\d{2}\b/,
      /\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/,
      /\b(this|next|last)\s+(week|month|year|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/,
      /\b\d+\s+(day|week|month|year|hour|minute)s?\s+(ago|from now|later|earlier)\b/,
    ],
  ],
  ["factual", [/\bwhat\s+is\b/, /\bwho\s+is\b/, /\bwhere\s+is\b/, /\b(definition|define|explain|meaning)\b/, /\bhow\s+(many|much|long|far)\b/]],
  ["entity", [/\b(tell\s+me\s+about|what\s+do\s+you\s+know\s+about)\b/, /\b(who\s+is|what\s+does)\s+[a-z]+\b/, /\b(about|regarding|concerning)\s+[a-z]+\b/]],
  [
    "preference",
    [
      /\b(prefer|like|dislike|want|hate|love|enjoy|favorite|best|worst)\b/,
      /\b(should\s+i|would\s+you|do\s+you\s+recommend)\b/,
      /\b(choose|pick|select|option|choice|decide)\b/,
    ],
  ],
  [
    "procedural",
    [
      /\bhow\s+(to|do|can|should|would)\b/,
      /\b(step|process|procedure|workflow|guide|tutorial)\b/,
      /\b(setup|install|configure|build|deploy|run|execute|start|stop)\b/,
    ],
  ],
];

/** Kheira: phrases that ask about a past episode even without a date word. */
const EPISODE_PATTERNS: RegExp[] = [
  /\bwhat\s+did\s+(we|i|you)\s+(decide|agree|do|say|discuss|choose|pick|find|conclude)\b/,
  /\b(which|what)\s+day('s|s)?\b/,
  /\bday\s+summary\b/,
  /\bwhat\s+happened\b/,
];

/** Regex intent of a query (mnemosyne classify_intent): the best-scoring class; temporal also from any date/episode cue. */
export function classifyIntent(query: string): QueryIntent {
  const q = query.toLowerCase();
  let best: IntentCategory = "general";
  let bestScore = 0;
  const signals: IntentCategory[] = [];
  for (const [category, patterns] of INTENT_PATTERNS) {
    let matches = 0;
    for (const p of patterns) {
      if (p.test(q)) {
        matches += 1;
        signals.push(category);
      }
    }
    if (matches > 0) {
      const s = Math.min(0.3 + matches * 0.15, 1);
      if (s > bestScore) {
        bestScore = s;
        best = category;
      }
    }
  }
  const episode = EPISODE_PATTERNS.some((p) => p.test(q));
  // A bare "after"/"before"/"when" alone (mnemosyne's first pattern) is too common to switch on past episodes;
  // a temporal best class, a resolvable date or an episode phrase is.
  const temporal = best === "temporal" || episode || extractTemporal(query, Date.UTC(2000, 0, 1)).from !== undefined;
  return { category: best, confidence: bestScore, signals, temporal };
}

// ---- temporal parser (mnemosyne core/temporal_parser.py) ------------------------------------------------------------

export type TemporalPrecision = "day" | "week" | "month" | "year" | "relative" | "unknown";

export interface TemporalHint {
  /** The resolved date (YYYY-MM-DD) or null. */
  date: string | null;
  precision: TemporalPrecision;
  /** Inclusive day window (YYYY-MM-DD) the prompt points at. */
  from?: string;
  to?: string;
  tags: string[];
}

const DAY_MAP: Record<string, number> = {
  monday: 0, tuesday: 1, wednesday: 2, thursday: 3, friday: 4, saturday: 5, sunday: 6,
  mon: 0, tue: 1, wed: 2, thu: 3, fri: 4, sat: 5, sun: 6,
};
const MONTH_MAP: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10,
  november: 11, december: 12, jan: 1, feb: 2, mar: 3, apr: 4, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};
const DAY_MS = 86_400_000;

/** A UTC calendar day as ms at 00:00. */
function utcDay(ms: number): number {
  return Math.floor(ms / DAY_MS) * DAY_MS;
}
function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}
/** Monday = 0 .. Sunday = 6 (Python weekday()). */
function weekday(ms: number): number {
  return (new Date(ms).getUTCDay() + 6) % 7;
}
function validDate(y: number, m: number, d: number): number | null {
  const t = Date.UTC(y, m - 1, d);
  const dt = new Date(t);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d ? t : null;
}

function resolveRelativeDay(ref: number, dayName: string, qualifier: "this" | "last" | "next"): number {
  const target = DAY_MAP[dayName];
  if (target === undefined) return ref;
  const cur = weekday(ref);
  if (qualifier === "this") return ref - (((cur - target) % 7 + 7) % 7) * DAY_MS;
  if (qualifier === "last") return ref - ((((cur - target + 7) % 7) + 7) * DAY_MS);
  const diff = ((target - cur) % 7 + 7) % 7 || 7;
  return ref + diff * DAY_MS;
}

function windowFor(d: number, precision: TemporalPrecision, ref: number): { from: string; to: string } | null {
  switch (precision) {
    case "day":
      return { from: iso(d), to: iso(d) };
    case "week": {
      const mon = d - weekday(d) * DAY_MS;
      return { from: iso(mon), to: iso(mon + 6 * DAY_MS) };
    }
    case "month": {
      const dt = new Date(d);
      const first = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth(), 1);
      const last = Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0);
      return { from: iso(first), to: iso(last) };
    }
    case "year": {
      const y = new Date(d).getUTCFullYear();
      return { from: `${y}-01-01`, to: `${y}-12-31` };
    }
    case "relative":
      return { from: iso(ref - 14 * DAY_MS), to: iso(ref) };
    default:
      return null;
  }
}

function parseNlDate(text: string, now: number): { d: number; precision: TemporalPrecision; tags: string[] } | null {
  const ref = utcDay(now);
  const lower = text.toLowerCase().trim();
  const dayTags = (d: number) => [iso(d)];

  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(text);
  if (m) {
    const d = validDate(Number(m[1]), Number(m[2]), Number(m[3]));
    if (d !== null) return { d, precision: "day", tags: dayTags(d) };
  }
  m = /\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/.exec(text);
  if (m) {
    let y = Number(m[3]);
    if (y < 100) y += 2000;
    const a = Number(m[1]);
    const b = Number(m[2]);
    const d = a > 12 ? validDate(y, b, a) : validDate(y, a, b);
    if (d !== null) return { d, precision: "day", tags: dayTags(d) };
  }
  m = /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/.exec(lower);
  if (m) {
    const d = validDate(m[3] ? Number(m[3]) : new Date(ref).getUTCFullYear(), MONTH_MAP[m[1]!] ?? 1, Number(m[2]));
    if (d !== null) return { d, precision: "day", tags: dayTags(d) };
  }
  if (/\bday\s+before\s+yesterday\b/.test(lower)) return { d: ref - 2 * DAY_MS, precision: "day", tags: dayTags(ref - 2 * DAY_MS) };
  if (/\btoday\b/.test(lower)) return { d: ref, precision: "day", tags: [...dayTags(ref), "today"] };
  if (/\byesterday\b/.test(lower)) return { d: ref - DAY_MS, precision: "day", tags: [...dayTags(ref - DAY_MS), "yesterday"] };
  if (/\btomorrow\b/.test(lower)) return { d: ref + DAY_MS, precision: "day", tags: [...dayTags(ref + DAY_MS), "tomorrow"] };

  m = /\b(last|this|next)\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun)\b/.exec(lower);
  if (m) {
    const d = resolveRelativeDay(ref, m[2]!, m[1] as "this" | "last" | "next");
    return { d, precision: "day", tags: [...dayTags(d), m[2]!, m[1]!] };
  }
  m = /\b(on\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b/.exec(lower);
  if (m) {
    const d = resolveRelativeDay(ref, m[2]!, "this");
    return { d, precision: "day", tags: [...dayTags(d), m[2]!] };
  }
  m = /\b(this|last|next)\s+(week|month|year)\b/.exec(lower);
  if (m) {
    const q = m[1]!;
    const unit = m[2] as "week" | "month" | "year";
    const dt = new Date(ref);
    let d = ref;
    if (unit === "week") d = q === "last" ? ref - 7 * DAY_MS : q === "next" ? ref + 7 * DAY_MS : ref;
    else if (unit === "month") d = q === "this" ? ref : Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + (q === "last" ? -1 : 1), 1);
    else d = q === "this" ? ref : Date.UTC(dt.getUTCFullYear() + (q === "last" ? -1 : 1), 0, 1);
    return { d, precision: unit, tags: [`${q}-${unit}`] };
  }
  m = /\b(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+(ago|before|earlier|back)\b/.exec(lower);
  if (m) {
    const n = Number(m[1]);
    const unit = m[2]!;
    const days = unit === "week" ? 7 * n : unit === "month" ? 30 * n : unit === "year" ? 365 * n : unit === "day" ? n : 0;
    const ms = unit === "hour" ? n * 3_600_000 : unit === "minute" ? n * 60_000 : unit === "second" ? n * 1000 : days * DAY_MS;
    if (!Number.isFinite(ms) || ms > 100 * 365 * DAY_MS) return null;
    const d = utcDay(now - ms);
    return { d, precision: unit === "day" || unit === "hour" || unit === "minute" || unit === "second" ? "day" : "week", tags: [iso(d), `${n}-${unit}s-ago`] };
  }
  if (/\b(recently|lately|not long ago)\b/.test(lower)) return { d: ref, precision: "relative", tags: ["recently"] };
  return null;
}

/** Temporal reference in a prompt (mnemosyne extract_temporal) plus the day window it points at. */
export function extractTemporal(text: string, now: number = Date.now()): TemporalHint {
  const r = parseNlDate(text, now);
  if (r === null) return { date: null, precision: "unknown", tags: [] };
  const out: TemporalHint = { date: iso(r.d), precision: r.precision, tags: r.tags };
  const w = windowFor(r.d, r.precision, utcDay(now));
  if (w !== null) {
    out.from = w.from;
    out.to = w.to;
  }
  return out;
}

// ---- D1: "what was true on <date>" -> as_of ------------------------------------------------------------------------

const MONTH_WORDS = "january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec";
const WEEKDAY_WORDS = "monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tue|wed|thu|fri|sat|sun";
const AS_OF_LEAD = /\b(?:back\s+on|on|as\s+of)\s+/g;
const DAY_MONTH = new RegExp(`^(?:the\\s+)?(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_WORDS})\\b\\.?(?:,?\\s+(\\d{4}))?`);
const MONTH_DAY = new RegExp(`^(${MONTH_WORDS})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(\\d{4}))?`);
const ANCHORED_OTHER = new RegExp(`^(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}/\\d{1,2}/\\d{2,4}|(?:(?:last|this)\\s+)?(?:${WEEKDAY_WORDS}))\\b`);
const IN_MONTH = new RegExp(`\\b(?:back\\s+in|what\\s+(?:was|were|did)\\b[^?.!]*?\\bin)\\s+(?:early\\s+|mid\\s+|late\\s+)?(${MONTH_WORDS})\\b(?:\\s+(\\d{4}))?`);

/** A day without a year is the last one on or before today (a question about what was true looks back). */
function pastDay(year: string | undefined, month: number, day: number, ref: number): number | null {
  const y = year !== undefined ? Number(year) : new Date(ref).getUTCFullYear();
  let d = validDate(y, month, day);
  if (d !== null && year === undefined && d > ref) d = validDate(y - 1, month, day);
  return d;
}

/**
 * D1: the day a prompt asks "what was true on" (YYYY-MM-DD), or null. "on 5 Dec", "back on December 2nd", "as of
 * 2026-12-05", "on Monday"; "what was my timezone in November" / "back in November" give the last day of that month.
 * Never after today. Null for an episode question (what happened / what did we decide).
 */
export function extractAsOf(text: string, now: number = Date.now()): string | null {
  const ref = utcDay(now);
  const lower = text.toLowerCase();
  // "what happened on Tuesday" / "what did we decide on 5 Dec" ask about an episode (capsules by date_hint), not about
  // what was true then: notes saved later about that day must stay findable.
  // "what was audited on 13 Nov" asks what happened too (a past participle after what was / were).
  if (EPISODE_PATTERNS.some((p) => p.test(lower)) || /\bwhat\s+(?:was|were)\s+[a-z]+ed\b/.test(lower)) return null;
  let d: number | null = null;
  for (const lead of lower.matchAll(AS_OF_LEAD)) {
    const rest = lower.slice((lead.index ?? 0) + lead[0].length);
    let m = DAY_MONTH.exec(rest);
    if (m) d = pastDay(m[3], MONTH_MAP[m[2]!.slice(0, 3)] ?? 0, Number(m[1]), ref);
    else if ((m = MONTH_DAY.exec(rest))) d = pastDay(m[3], MONTH_MAP[m[1]!.slice(0, 3)] ?? 0, Number(m[2]), ref);
    else if ((m = ANCHORED_OTHER.exec(rest))) {
      const r = parseNlDate(m[0], now);
      d = r !== null && r.precision === "day" ? r.d : null;
    }
    if (d !== null) break;
  }
  if (d === null) {
    const m = IN_MONTH.exec(lower);
    if (m) {
      const month = MONTH_MAP[m[1]!.slice(0, 3)] ?? 0;
      const cur = new Date(ref);
      const y = m[2] !== undefined ? Number(m[2]) : month <= cur.getUTCMonth() + 1 ? cur.getUTCFullYear() : cur.getUTCFullYear() - 1;
      if (month >= 1) d = Date.UTC(y, month, 0); // day 0 of the next month = the last day of this one
    }
  }
  if (d === null) return null;
  return iso(Math.min(d, ref));
}

// ---- the plan ----------------------------------------------------------------------------------------------------

export interface RecallPlan {
  /** Queries for recall, the raw prompt always first; a follow-up adds the expanded query. */
  queries: string[];
  follow_up: boolean;
  temporal: boolean;
  sources: ["item", "capsule"];
  max_capsules: number;
  /** Day window a temporal prompt points at; capsules from it are found and boosted. */
  date_hint?: { from: string; to: string };
  /** D1: "what was true on <date>": recall the items valid then (closed ones included). */
  as_of?: string;
}

/** The rule-based recall plan for one prompt. Pure and synchronous: no model, no I/O. */
export function planRecall(text: string, opts: { prevUserText?: string; now?: number } = {}): RecallPlan {
  const now = opts.now ?? Date.now();
  const raw = text.trim();
  const expanded = expandFollowUp(raw, opts.prevUserText);
  const intent = classifyIntent(raw);
  const plan: RecallPlan = {
    queries: expanded !== null ? [raw, expanded] : [raw],
    follow_up: expanded !== null,
    temporal: intent.temporal,
    sources: ["item", "capsule"],
    max_capsules: intent.temporal ? MAX_CAPSULES_TEMPORAL : MAX_CAPSULES,
  };
  if (intent.temporal) {
    const t = extractTemporal(raw, now);
    if (t.from !== undefined && t.to !== undefined) plan.date_hint = { from: t.from, to: t.to };
  }
  const asOf = extractAsOf(raw, now);
  if (asOf !== null) plan.as_of = asOf;
  return plan;
}

/** memory.recall bus params for a plan (schema/v1/aux-api.json bus memory.recall; `query` stays the raw prompt). */
export function recallParams(
  plan: RecallPlan,
  extra: { k?: number; max_tokens?: number; session_id?: string },
): Record<string, unknown> {
  const p: Record<string, unknown> = { query: plan.queries[0] ?? "" };
  if (plan.queries.length > 1) p.queries = [...plan.queries];
  p.sources = [...plan.sources];
  p.max_capsules = plan.max_capsules;
  if (plan.date_hint !== undefined) p.date_hint = { ...plan.date_hint };
  if (plan.as_of !== undefined) p.as_of = plan.as_of;
  if (extra.k !== undefined) p.k = extra.k;
  if (extra.max_tokens !== undefined) p.max_tokens = extra.max_tokens;
  if (extra.session_id !== undefined) p.session_id = extra.session_id;
  return p;
}
