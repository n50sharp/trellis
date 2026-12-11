// v1.1.0 C15 (Kheira M13d): the skill health review and the duplicate failure-note clean-up, as pure functions. The background
// agent's job kinds `skill_health` and `failure_notes` (agent-runtime/src/background/jobs/skill_health.ts, failure_notes.ts) run
// them; aux-node only hands out facts and applies writes. Specification: docs/78-v110-design.md 5.3 (rules first, one cheap
// call), 5.4 point 5 (clean duplicate failure notes), 5.7 'C15', 6.1-6.3 (background only) and 6.9 'C15'.
// Owner's words (CHANGELOG R186, Cheng 9 Dec): "Need something to monitor and review why certain skill work but failed to work
// later. Cleaning multiple failure is important."
//
// Reuse (named per the owner's rule):
// - Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) agent/curator.py: the curator decides by rules first and
//   reports each automatic transition in plain words (apply_automatic_transitions' run report) -> ruleReview, the
//   `reviewed skill ...` change lines; should_run_now (idle only) is the background gate in aux-node, here only "stop at once".
// - Hermes agent/background_review.py _DO_NOT_CAPTURE_BLOCK: "no negative claim from one transient failure" and "skill
//   failures are not memories" -> failure notes point to Skill health instead of piling up (agent-runtime review.ts carries
//   the do-not-capture line).
// - Hermes agent/learning_graph.py memory_fingerprint (content is the identity) -> the note fingerprint used to close a note
//   (mission/src/memory/refs.ts noteRef, the C9 fingerprint delete); aux-sdk fingerprint.ts normaliseErrorText for the
//   failure words.
// - VAOS trail_gate relevant_lessons (the notes that name the thing under review) -> notesNaming: up to 5 notes or items
//   that name the skill go into the review input (V8).
// - Kheira agent-runtime/src/review.ts (one curation-lane call, usage counted per lane) and memory/src/skill_runs.ts
//   whatChanged (the change lines the rules read; this file never computes them a second time).

/** At most this many skills are reviewed in one idle pass (design 5.3, 6.3: at most 5 model-using jobs per pass). */
export const MAX_REVIEWS_PER_PASS = 5;
/** A skill that never worked for this long, with no repair, is retired (design 5.3, last rule row). */
export const NEVER_WORKED_RETIRE_MS = 30 * 24 * 3_600_000;
/** The cause is at most this long (design 5.3). */
export const CAUSE_MAX = 200;
/** Notes or items naming the skill that go into the review input (V8). */
export const NOTES_IN_REVIEW = 5;

export type HealthReviewAction = "repair" | "rollback" | "relearn" | "retire" | "wait" | "needs_attention";
/** The actions a model answer may name (needs_attention is only ever the fallback). */
export const MODEL_ACTIONS: readonly HealthReviewAction[] = Object.freeze(["repair", "rollback", "relearn", "retire", "wait"]);

/** A whatChanged line (memory/src/skill_runs.ts Change). */
export interface ChangeLine {
  kind: string;
  text: string;
}

/** One failure group (memory/src/skill_runs.ts SkillFailureRow, the fields the review reads). */
export interface FailureGroupFact {
  count: number;
  error_text?: string | null;
  failed_step?: number | null;
  failed_step_text?: string | null;
  first_at?: string | null;
  last_at?: string | null;
}

/**
 * What the review of one skill reads: the skill_health row, G and B, the whatChanged lines and the failure groups, as aux-node
 * builds them from the C12 projection (bus skill.health_facts). Everything optional is "unknown": a rule needs its fact known.
 */
export interface SkillReviewFacts {
  skill: string;
  /** broken_after_working | never_worked | working (needs_attention flag) | ... */
  state: string;
  /** The review belongs to this run (skill_health_review.first_bad_run). */
  first_bad_run: string;
  first_bad_at?: string | null;
  last_good_at?: string | null;
  /** The first judged run of a skill that never worked. */
  first_run_at?: string | null;
  /** whatChanged(G, B) lines; empty for a skill that never worked. */
  changes?: ChangeLine[];
  /** The newest skill_write between G and B (date and who), for the rollback cause. */
  edit?: { at?: string | null; by?: string | null } | null;
  /** A kept older version exists (references/steps-v<n>.json or the text skill's kept bytes). */
  older_version?: boolean;
  /** Steps of the skill, and the steps whose target is gone (distinct failed steps with missing_target since B). */
  steps_total?: number | null;
  steps_missing?: number | null;
  /** Machines with a failed run since B, and machines with a good run since B (fleet skill_share_test included). */
  machines_failing?: string[];
  machines_working?: string[];
  /** A repair was saved since the first bad run (D97). */
  repaired?: boolean;
  failures?: FailureGroupFact[];
  good_error?: string | null;
  bad_error?: string | null;
  /** The head of the skill text (a few hundred characters). */
  skill_head?: string | null;
  /** The spoken name and other names the notes may use. */
  aliases?: string[];
}

export interface HealthDecision {
  /** Plain words, at most CAUSE_MAX characters. */
  cause: string;
  action: HealthReviewAction;
  why: string;
  by: "rules" | "model";
}

/** The answer when the model's reply is not the asked JSON (design 5.3: anything else = needs attention, cause unclear). */
export const CAUSE_UNCLEAR = "needs attention, cause unclear";

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const day = (iso?: string | null): string => (iso ? iso.slice(0, 10) : "an unknown date");
const hasKind = (f: SkillReviewFacts, ...kinds: string[]): boolean => (f.changes ?? []).some((c) => kinds.includes(c.kind));

/** The failed step in words from the biggest failure group that names one ("step 3 "Cloud layer""), or null. */
function stepWords(f: SkillReviewFacts): string | null {
  const g = (f.failures ?? []).find((x) => x.failed_step !== null && x.failed_step !== undefined);
  if (!g) return null;
  return `step ${g.failed_step}${g.failed_step_text ? ` "${clip(g.failed_step_text, 60)}"` : ""}`;
}

/**
 * Design 5.3, rules first: the table of what changed -> cause -> action. Null when no row decides (then one model call).
 * Order: a skill edit with an older version (rollback) first, because rolling back is the only change that can be tested
 * without the owner; then one machine only (the app on that machine, not the skill); then the page (repair or re-learn);
 * then never worked for 30 days (retire).
 */
export function ruleReview(f: SkillReviewFacts, nowMs: number): HealthDecision | null {
  if (hasKind(f, "skill_edit") && f.older_version === true) {
    const who = f.edit?.by ? ` by ${f.edit.by}` : "";
    return { cause: clip(`It broke after it was changed on ${day(f.edit?.at ?? f.first_bad_at)}${who}.`, CAUSE_MAX), action: "rollback", why: "the skill was edited after its last good run and the version that worked is kept", by: "rules" };
  }
  const failing = [...new Set(f.machines_failing ?? [])];
  const working = (f.machines_working ?? []).filter((m) => !failing.includes(m));
  if (failing.length === 1 && working.length > 0) {
    return { cause: clip(`It fails on ${failing[0]} only.`, CAUSE_MAX), action: "wait", why: `it still works on ${working.slice(0, 3).join(", ")}; check that machine's app`, by: "rules" };
  }
  if (hasKind(f, "page", "app_version")) {
    const total = f.steps_total ?? null;
    const missing = f.steps_missing ?? null;
    if (total !== null && total > 0 && missing !== null && missing * 2 > total) {
      return { cause: "The app changed a lot.", action: "relearn", why: `${missing} of ${total} steps are no longer on the page`, by: "rules" };
    }
    // half the steps or fewer: known counts, or one missing step (a single step is never "more than half" of a skill that worked)
    if ((total !== null && total > 0 && missing !== null) || (missing ?? 1) <= 1) {
      const step = stepWords(f);
      const cause = !hasKind(f, "page") ? "The app was updated and its page changed." : step ? `The app's page changed: ${step} is no longer there.` : "The app's page changed since it last worked.";
      return { cause: clip(cause, CAUSE_MAX), action: "repair", why: "half the steps or fewer are gone: the next run or check-up hands it over to repair", by: "rules" };
    }
  }
  if (f.state === "never_worked" && f.repaired !== true) {
    const since = Date.parse(f.first_run_at ?? f.first_bad_at ?? "");
    if (Number.isFinite(since) && nowMs - since >= NEVER_WORKED_RETIRE_MS) {
      return { cause: "It never worked.", action: "retire", why: "no good run in 30 days and no repair; retiring puts it away, restorable", by: "rules" };
    }
  }
  return null;
}

/** The system line of the one curation-lane call. */
export const HEALTH_REVIEW_SYSTEM = [
  "You find out why a saved skill stopped working. You are not talking to the owner and you change nothing.",
  'Answer with JSON only: {"cause": "<plain words, at most 200 characters>", "action": "repair|rollback|relearn|retire|wait", "why": "<one short sentence>"}.',
  "repair = a step's target moved; rollback = an edit broke it and an older version exists; relearn = the app changed a lot; retire = it never worked; wait = the app or machine is the problem, not the skill.",
].join("\n");

/** The review input (design 5.3): skill head, what changed, the top 3 failure groups with counts, G and B error text, V8 notes. */
export function buildHealthReviewPrompt(f: SkillReviewFacts, notes: readonly string[] = []): string {
  const groups = (f.failures ?? []).slice(0, 3).map((g) => {
    const step = g.failed_step !== null && g.failed_step !== undefined ? ` at step ${g.failed_step}${g.failed_step_text ? ` "${clip(g.failed_step_text, 60)}"` : ""}` : "";
    return `- ${g.count}x${step}: ${clip(g.error_text ?? "no error text", 200)}`;
  });
  return [
    `Skill: ${f.skill} (${f.state.replace(/_/g, " ")}).`,
    ...(f.skill_head ? ["", "Skill text (start):", clip(f.skill_head, 600)] : []),
    "",
    "What changed between the last good run and the first bad run:",
    ...((f.changes ?? []).length ? (f.changes ?? []).map((c) => `- ${c.text}`) : ["- (no good run to compare with)"]),
    "",
    "Failure groups (biggest first):",
    ...(groups.length ? groups : ["- none recorded"]),
    ...(f.good_error ? ["", `Error of the last good run: ${clip(f.good_error, 300)}`] : []),
    ...(f.bad_error ? ["", `Error of the first bad run: ${clip(f.bad_error, 300)}`] : []),
    ...(f.steps_total ? ["", `Steps: ${f.steps_total}; steps whose target is gone: ${f.steps_missing ?? "unknown"}.`] : []),
    ...(notes.length ? ["", "Notes that name this skill:", ...notes.slice(0, NOTES_IN_REVIEW).map((n) => `- ${clip(n.replace(/\s+/g, " "), 200)}`)] : []),
  ].join("\n");
}

/** Validates the model's answer (design 5.3); null for anything that is not {cause <= 200, action, why}. */
export function parseHealthReviewAnswer(text: string): { cause: string; action: HealthReviewAction; why: string } | null {
  const m = /\{[\s\S]*\}/.exec(text ?? "");
  if (!m) return null;
  let v: unknown;
  try {
    v = JSON.parse(m[0]);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const o = v as Record<string, unknown>;
  const cause = typeof o.cause === "string" ? o.cause.trim() : "";
  const action = o.action;
  const why = typeof o.why === "string" ? o.why.trim() : "";
  if (cause === "" || cause.length > CAUSE_MAX) return null;
  if (typeof action !== "string" || !(MODEL_ACTIONS as readonly string[]).includes(action)) return null;
  return { cause, action: action as HealthReviewAction, why: clip(why, 300) };
}

/** One cheap call: system + prompt in, the reply's text out (the job wires it to the curation lane). */
export type HealthReviewAsk = (req: { system: string; prompt: string; signal: AbortSignal }) => Promise<string>;

/**
 * The review of one skill: rules first (0 model calls); else exactly one call, validated; a bad or failed answer is
 * "needs attention, cause unclear". The review never changes a skill: it only returns the decision.
 */
export async function reviewSkillHealth(
  f: SkillReviewFacts,
  o: { ask: HealthReviewAsk; nowMs: number; signal: AbortSignal; notes?: readonly string[] },
): Promise<HealthDecision & { model_calls: number }> {
  const ruled = ruleReview(f, o.nowMs);
  if (ruled) return { ...ruled, model_calls: 0 };
  let reply = "";
  let failed = "";
  try {
    reply = await o.ask({ system: HEALTH_REVIEW_SYSTEM, prompt: buildHealthReviewPrompt(f, o.notes ?? []), signal: o.signal });
  } catch (e) {
    if (o.signal.aborted) throw e;
    failed = e instanceof Error ? e.message : String(e);
  }
  const parsed = failed ? null : parseHealthReviewAnswer(reply);
  if (!parsed) return { cause: CAUSE_UNCLEAR, action: "needs_attention", why: clip(failed ? `the model call failed: ${failed}` : "the model's answer was not the asked JSON", 300), by: "model", model_calls: 1 };
  return { ...parsed, by: "model", model_calls: 1 };
}

// ---------- failure notes (design 5.4 point 5) ----------

/** The one entry kept per skill. */
export const pointerText = (skill: string): string => `skill ${skill}: see Skill health`;

const FAILURE_RE = /\b(fail(?:s|ed|ing|ure|ures)?|broken|breaks|broke|does ?n[o']t work|did ?n[o']t work|do ?n[o']t work|not working|stopped working|no longer works?)\b/i;

/** Lowercase words only, so "Maps: show cloud" and "maps-show-cloud" read the same. */
export function plainWords(s: string): string {
  return ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
}

/** The names a note may use for a skill: its id, the id without the learned-/explore-/plan- prefix, and a short description. */
export function skillAliases(name: string, description?: string): string[] {
  const out = new Set<string>([name]);
  const bare = name.replace(/^(learned|explore|plan)-/, "");
  if (bare.length >= 4) out.add(bare);
  if (description && description.length <= 80 && plainWords(description).trim().length >= 4) out.add(description);
  return [...out];
}

/** True when the text names the skill by one of its names (whole words). */
export function namesSkill(text: string, aliases: readonly string[]): boolean {
  const t = plainWords(text);
  return aliases.some((a) => {
    const w = plainWords(a);
    return w.trim().length >= 4 && t.includes(w);
  });
}

/** True when the text reports a failure ("failed", "broken", "doesn't work", ...). */
export function saysFailure(text: string): boolean {
  return FAILURE_RE.test(text);
}

/** A memory item or a notes entry as the Memory page lists it (aux-node memory.manage list rows). */
export interface MemoryEntry {
  /** item:<id> or note:<agent>:<file>:<index>:<fp> */
  ref: string;
  agent: string;
  kind: "item" | "note";
  text: string;
  /** memory | user (notes only) */
  file?: string;
  /** valid_from of an item */
  since?: string;
  /** position in the notes file (notes only; a later entry is newer) */
  index?: number;
}

export interface SkillNames {
  name: string;
  aliases: string[];
}

/** Up to `max` entries that name the skill (V8 review input; VAOS trail_gate relevant_lessons), newest first. */
export function notesNaming(entries: readonly MemoryEntry[], s: SkillNames, max = NOTES_IN_REVIEW): string[] {
  return newestFirst(entries.filter((e) => namesSkill(e.text, s.aliases))).slice(0, max).map((e) => e.text);
}

/** Items by valid_from, then notes by position (a notes file is always in the prompt: its newest entry is the one kept). */
function newestFirst(entries: readonly MemoryEntry[]): MemoryEntry[] {
  return [...entries].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "note" ? -1 : 1;
    if (a.kind === "note") return (b.index ?? 0) - (a.index ?? 0) || (a.file === "memory" ? -1 : 1);
    return (b.since ?? "").localeCompare(a.since ?? "");
  });
}

/**
 * The failure notes per skill: entries that name a skill and a failure, each counted once (the longest name wins when it
 * names two skills). The kept pointer ("skill x: see Skill health") belongs to its skill too.
 */
export function groupFailureNotes(entries: readonly MemoryEntry[], skills: readonly SkillNames[]): Map<string, MemoryEntry[]> {
  const out = new Map<string, MemoryEntry[]>();
  const byLength = [...skills].sort((a, b) => Math.max(...b.aliases.map((x) => x.length)) - Math.max(...a.aliases.map((x) => x.length)));
  for (const e of entries) {
    const isPointer = skills.find((s) => e.text.trim() === pointerText(s.name));
    const s = isPointer ?? (saysFailure(e.text) ? byLength.find((k) => namesSkill(e.text, k.aliases)) : undefined);
    if (!s) continue;
    const list = out.get(s.name) ?? [];
    list.push(e);
    out.set(s.name, list);
  }
  return out;
}

export type CleanOp = { op: "rewrite" | "close"; skill: string; entry: MemoryEntry };

/**
 * Design 5.4 point 5: per skill, the newest failure note stays, rewritten to "skill <x>: see Skill health"; the rest are closed.
 * A skill that works again gets all its failure notes closed (they would mislead recall). A single note is left alone
 * (nothing duplicated) unless the skill works again. Per agent: each agent keeps its own pointer.
 */
export function planFailureNoteCleanup(groups: ReadonlyMap<string, readonly MemoryEntry[]>, workingAgain: ReadonlySet<string>): CleanOp[] {
  const ops: CleanOp[] = [];
  for (const [skill, list] of groups) {
    const perAgent = new Map<string, MemoryEntry[]>();
    for (const e of list) perAgent.set(e.agent, [...(perAgent.get(e.agent) ?? []), e]);
    for (const own of perAgent.values()) {
      if (workingAgain.has(skill)) {
        for (const e of own) ops.push({ op: "close", skill, entry: e });
        continue;
      }
      if (own.length < 2) continue;
      const [keep, ...rest] = newestFirst(own);
      // close the longer texts first: a notes entry is found by its text, and a shorter one may be part of a longer one
      for (const e of rest.sort((a, b) => b.text.length - a.text.length)) ops.push({ op: "close", skill, entry: e });
      if (keep!.text.trim() !== pointerText(skill)) ops.push({ op: "rewrite", skill, entry: keep! });
    }
  }
  return ops;
}

// ---------- workflow candidate lifecycle (v1.1.2 M11, 06-v1.1.2-design.md decision 4) ----------

/** A candidate workflow skill is kept after this many ok runs (`worked`). */
export const WORKFLOW_KEEP_RUNS = 2;
/** A candidate workflow skill is retired after this many failed runs (`failed` / `needs_agent`) before it is kept. */
export const WORKFLOW_RETIRE_FAILS = 2;

export interface WorkflowRunFact {
  result: string;
  seq?: number;
  at?: string;
}

export interface WorkflowCandidateFacts {
  /** Current usage state ("candidate", "active", "stale", "archived", ...). Only "candidate" is ever decided here. */
  state: string;
  /** Individual skill_run events (when available); whichever count reaches 2 first decides. */
  runs?: readonly WorkflowRunFact[];
  /** Aggregate counts from skill_health when individual runs are not passed. */
  good_runs?: number;
  bad_runs?: number;
  /** Optional skill_health.state ("working", "broken_after_working", "never_worked", ...). */
  health_state?: string;
  /** Whether the skill is currently in use; a candidate is never retired while true. */
  in_use?: boolean;
}

export interface WorkflowCandidateDecision {
  action: "keep" | "retire" | "wait" | "none";
  ok: number;
  failed: number;
  reason: string;
}

/**
 * Pure M11 decision for one workflow candidate:
 * - Only `state === "candidate"` is evaluated (a kept `active` skill is never retired by this rule).
 * - 2 ok runs -> `keep`; 2 failed runs first -> `retire` (or `wait` when `in_use === true`); else `wait`.
 * - Unjudged runs (`untested`, `held`, `needs_input`, `already_past`) are ignored.
 */
export function decideWorkflowCandidate(f: WorkflowCandidateFacts): WorkflowCandidateDecision {
  if (f.state !== "candidate") {
    return { action: "none", ok: Math.max(0, Math.floor(f.good_runs ?? 0)), failed: Math.max(0, Math.floor(f.bad_runs ?? 0)), reason: "not a candidate" };
  }
  if (f.runs !== undefined) {
    const ordered = f.runs
      .map((r, i) => ({ r, i }))
      .sort((a, b) => (a.r.seq ?? 0) - (b.r.seq ?? 0) || ((a.r.at ?? "") < (b.r.at ?? "") ? -1 : (a.r.at ?? "") > (b.r.at ?? "") ? 1 : 0) || a.i - b.i)
      .map((x) => x.r);
    let ok = 0;
    let failed = 0;
    for (const r of ordered) {
      if (r.result === "worked") {
        ok++;
        if (ok >= WORKFLOW_KEEP_RUNS) return { action: "keep", ok, failed, reason: `${ok} ok runs` };
      } else if (r.result === "failed" || r.result === "needs_agent") {
        failed++;
        if (failed >= WORKFLOW_RETIRE_FAILS) {
          if (f.in_use === true) return { action: "wait", ok, failed, reason: "skill is in use" };
          return { action: "retire", ok, failed, reason: `${failed} failed runs first` };
        }
      }
    }
    return { action: "wait", ok, failed, reason: "waiting for 2 ok or 2 failed runs" };
  }
  const ok = Math.max(0, Math.floor(f.good_runs ?? 0));
  const failed = Math.max(0, Math.floor(f.bad_runs ?? 0));
  if (ok >= WORKFLOW_KEEP_RUNS && (failed < WORKFLOW_RETIRE_FAILS || f.health_state === "broken_after_working" || f.health_state === "working")) {
    return { action: "keep", ok, failed, reason: `${ok} ok runs` };
  }
  if (failed >= WORKFLOW_RETIRE_FAILS && ok < WORKFLOW_KEEP_RUNS) {
    if (f.in_use === true) return { action: "wait", ok, failed, reason: "skill is in use" };
    return { action: "retire", ok, failed, reason: `${failed} failed runs first` };
  }
  if (ok >= WORKFLOW_KEEP_RUNS) return { action: "keep", ok, failed, reason: `${ok} ok runs` };
  return { action: "wait", ok, failed, reason: "waiting for 2 ok or 2 failed runs" };
}
