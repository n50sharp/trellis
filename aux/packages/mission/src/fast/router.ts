// R76 (v0.11.2) fast skill router, watch-only (card jevroute; docs/fast-decisions.md). Owner's words (CHANGELOG R76):
// "once there is already a skill in doing some tasks, JEV model can help to select and execute it without much delay".
//
// Pure: every outside thing is injected (the learned skills and read ops of this machine, the irreversible-label rule, the
// JEV decider's choose / yesno). This file never runs a skill or any tool: it only GUESSES which one an Agent Chat message
// asks for. The caller decides what to do with the guess (this card: only compare it with what the big model did).
//
// Rungs:
//   0  the message names a learned skill exactly (case-insensitive: "run show cloud layer") -> that skill, no JEV call.
//   1  shortlist the skills and read ops by word overlap of name + description with the message, top 8.
//   2  one JEV choose over the shortlist + "none", then one yes/no "is this exactly what was asked" (at least 0.8).
// A skill whose steps hit an irreversible label (pay / delete / send ...) is never a candidate, on any rung.
// JEV only sees names, one-line descriptions and the owner's own words; the decider masks secrets and refuses sensitive text.

export const ROUTE_SHORTLIST = 8;
export const ROUTE_EXACT_MIN = 0.8;
export const ROUTE_LIMIT_MS = 1500;

export interface RouteCandidate {
  /** Letters, digits and _ . : / ~ + - only (the decider's option id rule). */
  id: string;
  /** The spoken name ("show cloud layer") or the read op's name. */
  name: string;
  kind: "skill" | "op";
  /** One line about it. */
  description: string;
  /** The names of the things its steps click or select; checked against the irreversible-label rule. */
  labels?: readonly string[];
  /** The app (origin) a learned skill belongs to: the fast path acts in an open pane of this app. */
  app?: string;
}

export interface RoutePick {
  id: string;
  name: string;
  kind: "skill" | "op";
  app?: string;
}

export type RouteResult =
  | { pick: RoutePick; confidence: number; margin: number; via: "exact" | "jev"; model?: string }
  /** `considered`: JEV picked this one but was not sure enough (card jevact tells the big model so it does not search again). */
  | { none: true; reason: string; considered?: { name: string; confidence: number } };

export interface RouterDeps {
  /** The learned skills and the read ops of the apps open on this machine. */
  candidates: () => readonly RouteCandidate[] | Promise<readonly RouteCandidate[]>;
  /** True when a step label is irreversible (pay, delete, send, accept terms, an unknown form submit). */
  irreversible: (label: string) => boolean;
  /** The JEV decider (fast.ts createFastDecider). Fallbacks come back as {fallback: reason}. */
  choose: (q: {
    use: "route";
    state: Record<string, unknown>;
    options: ReadonlyArray<{ id: string; description: string }>;
    question: string;
  }) => Promise<{ pick: string; confidence: number; margin: number; model?: string } | { fallback: string }>;
  yesno: (q: { use: "route"; state: Record<string, unknown>; question: string }) => Promise<{ p: number } | { fallback: string }>;
  /** The whole router never takes longer than this (default 1.5 s). */
  limitMs?: number;
}

const OPTION_ID = /^[A-Za-z0-9_.:/~+-]{1,128}$/;
const STOP = new Set(["the", "a", "an", "and", "or", "to", "of", "in", "on", "for", "me", "my", "please", "can", "you", "run", "show", "open", "is", "it", "this", "that", "with", "from", "at", "be", "do", "go", "get", "now"]);

function norm(s: string): string {
  return s.toLowerCase().replace(/\s+/g, " ").trim();
}

function words(s: string): string[] {
  return (s.toLowerCase().match(/[a-z0-9]+/g) ?? []).map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w)).filter((w) => w.length >= 2 && !STOP.has(w));
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n - 1)}…` : one;
}

/** Whole-word (phrase) containment of `name` in `message`, both lower-cased. */
function names(message: string, name: string): boolean {
  if (!name) return false;
  const m = ` ${message.replace(/[^a-z0-9]+/g, " ").trim()} `;
  const n = ` ${name.replace(/[^a-z0-9]+/g, " ").trim()} `;
  return n.trim() !== "" && m.includes(n);
}

const toPick = (c: RouteCandidate): RoutePick => ({ id: c.id, name: c.name, kind: c.kind, ...(c.app ? { app: c.app } : {}) });

/** The score of a candidate for a message: shared words, a word of the name counting double. 0 means no overlap. */
function score(msgWords: ReadonlySet<string>, c: RouteCandidate): number {
  let s = 0;
  const nameWords = new Set(words(c.name));
  for (const w of nameWords) if (msgWords.has(w)) s += 2;
  for (const w of new Set(words(c.description))) if (!nameWords.has(w) && msgWords.has(w)) s += 1;
  return s;
}

export function createRouter(deps: RouterDeps): { route(message: string): Promise<RouteResult>; routeDetailed(message: string): Promise<RouteResult> } {
  const limit = deps.limitMs ?? ROUTE_LIMIT_MS;

  async function usable(): Promise<RouteCandidate[]> {
    const all = await deps.candidates();
    const seen = new Set<string>();
    const out: RouteCandidate[] = [];
    for (const c of all) {
      if (!c || typeof c.id !== "string" || !OPTION_ID.test(c.id) || c.id === "none" || seen.has(c.id) || typeof c.name !== "string" || !c.name.trim()) continue;
      if (c.kind === "skill" && (c.labels ?? []).some((l) => deps.irreversible(l))) continue; // never offered, never picked
      seen.add(c.id);
      out.push(c);
    }
    return out;
  }

  async function inner(message: string): Promise<RouteResult> {
    const text = typeof message === "string" ? message : "";
    if (!text.trim()) return { none: true, reason: "empty" };
    const cands = await usable();
    if (cands.length === 0) return { none: true, reason: "no_candidates" };

    // Rung 0: the message names a learned skill exactly. The longest name wins; a tie of different skills goes on to JEV.
    const low = norm(text);
    const hits = cands.filter((c) => c.kind === "skill" && names(low, norm(c.name)));
    if (hits.length > 0) {
      const longest = Math.max(...hits.map((c) => norm(c.name).length));
      const top = hits.filter((c) => norm(c.name).length === longest);
      if (top.length === 1) return { pick: toPick(top[0]!), confidence: 1, margin: 1, via: "exact" };
    }

    // Rung 1: shortlist by word overlap.
    const mw = new Set(words(text));
    const ranked = cands
      .map((c) => ({ c, s: score(mw, c) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || a.c.name.localeCompare(b.c.name) || a.c.id.localeCompare(b.c.id))
      .slice(0, ROUTE_SHORTLIST)
      .map((x) => x.c);
    if (ranked.length === 0) return { none: true, reason: "no_candidates" };

    // Rung 2: one choice (the 8 + none), then one yes/no. JEV sees names, one-line descriptions and the owner's words only.
    const options = ranked.map((c) => ({ id: c.id, description: clip(`${c.name}: ${c.description}`, 200) }));
    const chosen = await deps.choose({
      use: "route",
      state: { message: text },
      options,
      question: "Which one of these is exactly what the owner asked for? Answer none if none of them fits.",
    });
    if ("fallback" in chosen) return { none: true, reason: chosen.fallback };
    const picked = ranked.find((c) => c.id === chosen.pick);
    if (!picked) return { none: true, reason: "malformed" };
    const sure = await deps.yesno({
      use: "route",
      state: { message: text, name: picked.name, description: clip(picked.description, 200) },
      question: "Is this skill exactly what the owner asked for?",
    });
    if ("fallback" in sure) return { none: true, reason: sure.fallback };
    if (sure.p < ROUTE_EXACT_MIN) return { none: true, reason: "not_exact", considered: { name: picked.name, confidence: sure.p } };
    return { pick: toPick(picked), confidence: chosen.confidence, margin: chosen.margin, via: "jev", ...(chosen.model ? { model: chosen.model } : {}) };
  }

  async function routeDetailed(message: string): Promise<RouteResult> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<RouteResult>((resolve) => {
      timer = setTimeout(() => resolve({ none: true, reason: "timeout" }), limit);
      timer.unref?.();
    });
    try {
      return await Promise.race([inner(message).catch((): RouteResult => ({ none: true, reason: "error" })), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return {
    /** The guess, with the shape the watch-only card (jevroute) fixed. */
    async route(message) {
      const r = await routeDetailed(message);
      if ("none" in r && r.considered) return { none: true, reason: r.reason };
      return r;
    },
    /** The same guess, and a "none" that says which skill JEV leaned to and how sure (card jevact: the big model is told). */
    routeDetailed,
  };
}
