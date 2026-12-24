// Capsule sections: deterministic constraint quoting and identifier index, model-section parsing, rendering,
// summary call with timeout and deterministic fallback (E08-S03; research 13 section 2.3 compact() steps 3-5).
import { FALLBACK_GOAL, NO_RESUME_SENTENCE, historyPointer } from "./prompts.ts";
import { headByTokens } from "./tokens.ts";
import type { CapsuleLevel, CapsuleSections, SummarizeFn, SummarizeResult, TokenCounter } from "./types.ts";

/** Words that make a user sentence a rule to quote verbatim. */
const CONSTRAINT_RE =
  /\b(must|never|always|do not|don't|does not|should not|shouldn't|must not|cannot|is required|are required|forbidden|not allowed|only ever)\b/i;

/** Sentences or lines of user text that state rules, verbatim and in first-seen order, without duplicates. */
export function extractConstraints(userTexts: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const t of userTexts) {
    for (const line of t.split(/\r?\n/)) {
      for (const raw of line.split(/(?<=[.!?])\s+/)) {
        const s = raw.trim();
        if (s.length === 0 || !CONSTRAINT_RE.test(s) || seen.has(s)) continue;
        seen.add(s);
        out.push(s);
      }
    }
  }
  return out;
}

const IDENT_RES: RegExp[] = [
  /\bhttps?:\/\/[^\s<>"'`)\]]+/g, // URLs
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, // UUIDs
  /\b(?=[0-9a-f]*[a-f])(?=[0-9a-f]*[0-9])[0-9a-f]{7,64}\b/g, // hex hashes
  /(?:[A-Za-z]:\\|~\/|\.{1,2}\/|\/)?[\w.-]+(?:[\\/][\w.-]+)+/g, // paths
  /\bE_[A-Z_]{2,}\b/g, // error codes
  /\b[A-Za-z][\w-]*-\d+\b/g, // ticket-like ids (T031, E08-S03 style handled below)
  /\b[A-Z]\d{2,}(?:-[A-Z]\d+)?\b/g, // T031, E08-S03
  /\b\d+(?:\.\d+)+\b|\b\d{2,}\b/g, // versions and numbers with at least two digits
];

/** Identifiers found by regex, in first-seen order, deduplicated, capped. */
export function extractIdentifiers(texts: string[], cap = 200): string[] {
  const found: Array<{ pos: number; ord: number; v: string }> = [];
  let ord = 0;
  for (const t of texts) {
    const local: Array<{ pos: number; v: string }> = [];
    for (const re of IDENT_RES) {
      for (const m of t.matchAll(re)) {
        const v = m[0].replace(/[.,;:]+$/, "");
        if (v.length >= 2) local.push({ pos: m.index ?? 0, v });
      }
    }
    local.sort((a, b) => a.pos - b.pos || b.v.length - a.v.length);
    for (const l of local) found.push({ pos: l.pos, ord: ord++, v: l.v });
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const f of found) {
    if (seen.has(f.v)) continue;
    // Skip fragments of an identifier already listed (a number inside a path, a hash inside a URL).
    if (out.some((o) => o.includes(f.v))) {
      seen.add(f.v);
      continue;
    }
    seen.add(f.v);
    out.push(f.v);
    if (out.length >= cap) break;
  }
  return out;
}

const LIBRARY_SECTIONS = new Set(["constraints", "identifiers", "identifiers index", "last user message"]);

/** Splits model output into the four model sections by markdown heading. Missing sections become "". */
export function parseModelSections(text: string): Pick<CapsuleSections, "goal" | "decisions" | "open_items" | "next_actions"> {
  const keys: Record<string, "goal" | "decisions" | "open_items" | "next_actions"> = {
    goal: "goal",
    decisions: "decisions",
    "open items": "open_items",
    "next actions": "next_actions",
  };
  const out = { goal: "", decisions: "", open_items: "", next_actions: "" };
  let cur: keyof typeof out | null = null;
  const buf: Record<string, string[]> = { goal: [], decisions: [], open_items: [], next_actions: [] };
  for (const line of text.split(/\r?\n/)) {
    const h = /^#{1,6}\s*(.+?)\s*:?\s*$/.exec(line);
    if (h) {
      const k = keys[h[1].toLowerCase()];
      if (k) {
        cur = k;
        continue;
      }
      if (LIBRARY_SECTIONS.has(h[1].toLowerCase())) {
        // A section the library owns (the model wrote one anyway): drop it until the next model section.
        cur = null;
        continue;
      }
    }
    if (cur) buf[cur].push(line);
  }
  for (const k of Object.keys(out) as Array<keyof typeof out>) out[k] = buf[k].join("\n").trim();
  return out;
}

export function quoteConstraint(c: string): string {
  return `> ${c}`;
}

const NONE = "(none recorded)";

/** Renders capsule sections in the fixed order; the last line points to history tools. */
export function renderSections(capsuleId: string, s: CapsuleSections, extraTail: string[] = []): string {
  const parts: string[] = [];
  parts.push("## Goal", s.goal || NONE);
  parts.push("## Constraints", s.constraints.length ? s.constraints.map(quoteConstraint).join("\n") : NONE);
  parts.push("## Decisions", s.decisions || NONE);
  parts.push("## Identifiers index", s.identifiers.length ? s.identifiers.map((i) => `- ${i}`).join("\n") : NONE);
  parts.push("## Open items", s.open_items || NONE);
  if (s.last_user_message !== undefined) parts.push("## Last user message", quoteConstraint(s.last_user_message));
  parts.push("## Next actions", s.next_actions || NONE);
  for (const t of extraTail) parts.push(t);
  parts.push(historyPointer(capsuleId));
  return parts.join("\n");
}

/** Renders a capsule as one context message, tagged with its id, level and covered range. */
export function capsuleMessageText(c: { capsule_id: string; level: CapsuleLevel; covers: [string, string]; text: string }): string {
  return `<capsule id="${c.capsule_id}" level="${c.level}" covers="${c.covers[0]}..${c.covers[1]}">\n${c.text}\n</capsule>`;
}

export class SummaryTimeout extends Error {
  constructor(ms: number) {
    super(`summary call timed out after ${ms} ms`);
    this.name = "SummaryTimeout";
  }
}

/** Calls summarize with an abort signal and a timeout; rejects on either failure. */
export async function summarizeWithTimeout(fn: SummarizeFn, prompt: string, timeoutMs: number): Promise<SummarizeResult> {
  const ac = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      ac.abort();
      reject(new SummaryTimeout(timeoutMs));
    }, timeoutMs);
  });
  try {
    const r = await Promise.race([Promise.resolve().then(() => fn(prompt, { signal: ac.signal })), timeout]);
    if (!r || typeof r.text !== "string") throw new Error("summarize returned no text");
    return r;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function fallbackSections(constraints: string[], identifiers: string[], lastUser: string | undefined): CapsuleSections {
  const s: CapsuleSections = { goal: FALLBACK_GOAL, constraints, decisions: "", identifiers, open_items: "", next_actions: "" };
  if (lastUser !== undefined) s.last_user_message = lastUser;
  return s;
}

/** Capsule text from its sections; handover levels end with the fixed no-resume sentence. */
export function renderCapsuleText(capsuleId: string, level: CapsuleLevel, s: CapsuleSections): string {
  return renderSections(capsuleId, s, level === "segment" ? [] : [NO_RESUME_SENTENCE]);
}

/**
 * Trims sections until the rendered capsule fits `maxTokens`, oldest-detail first: identifiers, decisions,
 * open items, goal (each halved, then dropped). Constraints, next actions and the fixed lines are never cut.
 * Returns the trimmed sections and whether they fit.
 */
export function fitSections(
  capsuleId: string,
  level: CapsuleLevel,
  sections: CapsuleSections,
  maxTokens: number,
  count: TokenCounter,
): { sections: CapsuleSections; text: string; fits: boolean } {
  const s: CapsuleSections = { ...sections, constraints: [...sections.constraints], identifiers: [...sections.identifiers] };
  let text = renderCapsuleText(capsuleId, level, s);
  const steps: Array<() => boolean> = [
    () => {
      if (s.identifiers.length === 0) return false;
      s.identifiers = s.identifiers.slice(0, Math.floor(s.identifiers.length / 2));
      return true;
    },
    ...(["decisions", "open_items", "goal"] as const).map((k) => () => {
      if (!s[k]) return false;
      const t = count(s[k]);
      s[k] = t <= 16 ? "" : headByTokens(s[k], Math.floor(t / 2), count);
      return true;
    }),
  ];
  for (const step of steps) {
    while (count(text) > maxTokens && step()) text = renderCapsuleText(capsuleId, level, s);
  }
  return { sections: s, text, fits: count(text) <= maxTokens };
}
