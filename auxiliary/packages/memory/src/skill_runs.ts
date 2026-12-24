// Skill health watch, part 1: the skill run history, identical failures grouped,
// and the health state of each skill, derived from the ledger (ADR-004: rebuildable, the ledger stays append-only).
// Specification references:
// - docs/78-v110-design.md 5.1 (skill_run payload, the skill_runs / skill_failures / skill_health tables)
// - docs/78-v110-design.md 5.2 (healthOf states, whatChanged lines), 5.4 point 1 (fp groups) and point 2 (hold facts)
// - CHANGELOG (owner: "monitor and review why certain skill work but failed to work later. Cleaning multiple
//   failure is important.")
//
// Reuse (named per the owner's rule):
// - Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) tools/skill_usage.py _empty_record / bump_use: the
//   per-skill record of counters and last-activity times (use_count, last_used_at, state, created_by) -> the skill_health
//   counters runs, good_runs, good_test_runs, bad_runs, last_run_at, kept whole even when old run rows are pruned.
// - Hermes agent/learning_graph.py memory_fingerprint (the content is the identity) -> the failure fingerprint, which lives in
//   aux-sdk/src/fingerprint.ts (one copy for every grouping); used here only when a run record carries no fp.
// - Kheira mission/src/learn/plan_journal.ts DROP_AFTER = 2 and explore_skill.ts GAVE_UP_AFTER = 2 / REOPEN_AFTER_MS =
//   7 days -> the same "two in a row" rule and the same reopen time, so Kheira has one rule, not three.
// - Hermes agent/background_review.py: no negative claim from one transient failure -> one failure is "wobbly", not flagged.

import type { LedgerEvent } from "@trellis/aux-sdk";
import { failureFingerprint } from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";

/** Rows kept per skill besides the last good run, the first bad run and the first run of every fp. */
export const RUNS_KEPT = 50;
/** Two judged failures in a row flag a skill that worked (plan_journal.ts DROP_AFTER, explore_skill.ts GAVE_UP_AFTER). */
export const DROP_AFTER = 2;
/** A hold lifts by itself after this long (explore_skill.ts REOPEN_AFTER_MS); the hold-lift job writes skill_hold_lifted {reason: expired}. */
export const REOPEN_AFTER_MS = 7 * 24 * 3_600_000;

/** Ledger kinds this projection reads. */
export const SKILL_HEALTH_KINDS: ReadonlySet<string> = new Set(["skill_run", "skill_health_review", "skill_hold_lifted", "skill_write"]);

export type Judged = "good" | "bad" | "";
/** untested = no judged run yet (the design's four states plus this one, so a new skill is not called "working"). */
export type HealthState = "working" | "broken_after_working" | "never_worked" | "retired" | "untested";

/** One run as healthOf / whatChanged read it: a skill_runs row, or a skill_run payload through runFromPayload. */
export interface SkillRunLike {
  run_id: string;
  skill?: string;
  at: string;
  seq?: number;
  result: string;
  via?: string | null;
  skill_kind?: string | null;
  skill_hash?: string | null;
  steps_version?: number | null;
  fp?: string | null;
  failed_step?: number | null;
  failed_step_text?: string | null;
  error_code?: string | null;
  error_text?: string | null;
  page_sig?: string | null;
  missing_target?: boolean | number | null;
  app_version?: string | null;
  model?: string | null;
  kheira_version?: string | null;
  machine?: string | null;
  inputs_hash?: string | null;
}

/** worked = good; failed and needs_agent = bad; needs_input, untested, already_past and held = neither (design 5.1). */
export function judgedOf(result: string): Judged {
  if (result === "worked") return "good";
  if (result === "failed" || result === "needs_agent") return "bad";
  return "";
}

const TEST_VIAS = new Set(["test", "checkup", "share_test"]);

/** A good run that was a test run (a test, the check-up or the fleet arrival test). */
export function isTestRun(r: Pick<SkillRunLike, "via">): boolean {
  return TEST_VIAS.has(r.via ?? "");
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function int(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : null;
}

/** A skill_run payload as a run (failed_step and app flattened); null without skill or result. fp is filled for a bad run. */
export function runFromPayload(p: Record<string, unknown>, ev?: Pick<LedgerEvent, "ts" | "seq" | "event_id">): SkillRunLike | null {
  const skill = str(p.skill);
  const result = str(p.result);
  const run_id = str(p.run_id) ?? str(ev?.event_id);
  if (skill === null || result === null || run_id === null) return null;
  const fs = p.failed_step !== null && typeof p.failed_step === "object" ? (p.failed_step as Record<string, unknown>) : {};
  const failed_step = int(fs.index);
  const error_code = str(p.error_code);
  const error_text = typeof p.error_text === "string" ? p.error_text.slice(0, 300) : null;
  let fp = judgedOf(result) === "good" ? "" : (str(p.fp) ?? "");
  if (fp === "" && (judgedOf(result) === "bad" || result === "held")) {
    fp = failureFingerprint({ skill, error_code, step_index: failed_step, error_text });
  }
  return {
    run_id,
    skill,
    at: str(p.at) ?? ev?.ts ?? "",
    seq: ev?.seq,
    result,
    via: str(p.via),
    skill_kind: str(p.skill_kind) ?? "learned",
    skill_hash: str(p.skill_hash),
    steps_version: int(p.steps_version),
    fp,
    failed_step,
    failed_step_text: typeof fs.text === "string" ? fs.text.slice(0, 200) : null,
    error_code,
    error_text,
    page_sig: str(p.page_sig),
    missing_target: p.missing_target === true,
    app_version: str(p.app_version),
    model: str(p.model),
    kheira_version: str(p.kheira_version),
    machine: str(p.machine),
    inputs_hash: str(p.inputs_hash),
  };
}

export interface HealthOptions {
  retired?: boolean;
  /** Totals kept in skill_health (old rows are pruned; the counters are not). The larger of these and the rows wins. */
  goodRuns?: number;
  goodTestRuns?: number;
  badRuns?: number;
}

export interface Health {
  state: HealthState;
  /** Working, but the newest judged run failed (one failure): shown, never flagged. */
  wobbly: boolean;
  /** broken_after_working or never_worked: the review looks at it. */
  flagged: boolean;
  good_runs: number;
  good_test_runs: number;
  bad_runs: number;
  /** G: the newest good run. */
  last_good_run: string | null;
  /** B: the first bad run after G (with no good run ever: the first bad run). */
  first_bad_run: string | null;
  fails_in_row: number;
  /** Trailing failures with the newest failure's fp. */
  same_fail_in_row: number;
  last_working_hash: string | null;
}

function order(runs: readonly SkillRunLike[]): SkillRunLike[] {
  return runs
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (a.r.seq ?? 0) - (b.r.seq ?? 0) || (a.r.at < b.r.at ? -1 : a.r.at > b.r.at ? 1 : 0) || a.i - b.i)
    .map((x) => x.r);
}

/**
 * Design 5.2: the health of one skill from its runs (any order; seq, then at, decides).
 * - working: the newest judged run worked, or one failure after good runs (wobbly);
 * - broken_after_working: at least 1 good test run or 2 good runs, then the 2 newest judged runs failed (DROP_AFTER);
 * - never_worked: 2 or more failures and no good run ever;
 * - retired: archived, whatever its runs; untested: no judged run yet.
 */
export function healthOf(runs: readonly SkillRunLike[], opts: HealthOptions = {}): Health {
  const judged = order(runs).filter((r) => judgedOf(r.result) !== "");
  const goods = judged.filter((r) => judgedOf(r.result) === "good");
  const good_runs = Math.max(opts.goodRuns ?? 0, goods.length);
  const good_test_runs = Math.max(opts.goodTestRuns ?? 0, goods.filter(isTestRun).length);
  const bad_runs = Math.max(opts.badRuns ?? 0, judged.length - goods.length);
  let lastGoodIdx = -1;
  for (let i = judged.length - 1; i >= 0; i--) {
    if (judgedOf(judged[i]!.result) === "good") {
      lastGoodIdx = i;
      break;
    }
  }
  const lastGood = lastGoodIdx >= 0 ? judged[lastGoodIdx]! : undefined;
  const firstBad = judged.slice(lastGoodIdx + 1)[0];
  const fails_in_row = judged.length - 1 - lastGoodIdx;
  let same_fail_in_row = 0;
  if (fails_in_row > 0) {
    const newestFp = judged[judged.length - 1]!.fp ?? "";
    for (let i = judged.length - 1; i > lastGoodIdx && (judged[i]!.fp ?? "") === newestFp; i--) same_fail_in_row++;
  }
  let state: HealthState;
  if (opts.retired) state = "retired";
  else if (judged.length === 0 && good_runs === 0 && bad_runs === 0) state = "untested";
  else if (fails_in_row >= DROP_AFTER && (good_test_runs >= 1 || good_runs >= 2)) state = "broken_after_working";
  else if (good_runs === 0 && bad_runs >= DROP_AFTER) state = "never_worked";
  else state = good_runs === 0 && bad_runs === 0 ? "untested" : "working";
  return {
    state,
    wobbly: state === "working" && fails_in_row >= 1,
    flagged: state === "broken_after_working" || state === "never_worked",
    good_runs,
    good_test_runs,
    bad_runs,
    last_good_run: lastGood?.run_id ?? null,
    first_bad_run: firstBad?.run_id ?? null,
    fails_in_row,
    same_fail_in_row,
    last_working_hash: lastGood?.skill_hash ?? null,
  };
}

/** A skill_write between G and B (op, who, date), read from the ledger by the caller. */
export interface SkillWrite {
  op: string;
  at: string;
  by?: string;
  version?: number;
}

export type ChangeKind = "skill_edit" | "app_version" | "page" | "model" | "kheira_version" | "machine" | "inputs" | "who_ran" | "nothing";

export interface Change {
  kind: ChangeKind;
  /** One plain line for the owner. */
  text: string;
}

export const NOTHING_CHANGED =
  "Nothing Kheira can see changed: the skill, app version, model and machine are the same; the page or the data probably changed.";

const differs = (a: string | number | null | undefined, b: string | number | null | undefined): boolean =>
  a !== null && a !== undefined && b !== null && b !== undefined && a !== b;

const RAN_BY: Record<string, string> = {
  agent: "an agent",
  owner: "you",
  test: "a test run",
  checkup: "the check-up",
  mission: "a mission",
  fast_route: "a quick route", // legacy: only old runs carry it (the quick route was removed in v1.3.2)
  share_test: "the fleet arrival test",
  turn: "an agent turn",
};

/**
 * Design 5.2: what changed between the last good run G and the first bad run B. Each line shows only when it differs
 * (never guessed: a value unknown on either side says nothing); with no line, the one "nothing Kheira can see" line.
 */
export function whatChanged(G: SkillRunLike, B: SkillRunLike, writesBetween: readonly SkillWrite[] = []): Change[] {
  const out: Change[] = [];
  if (differs(G.skill_hash, B.skill_hash) || differs(G.steps_version, B.steps_version)) {
    const ver = differs(G.steps_version, B.steps_version) ? ` (steps version ${G.steps_version} to ${B.steps_version})` : "";
    const writes = writesBetween
      .filter((w) => w.at > G.at && w.at <= B.at)
      .map((w) => `${w.op} on ${w.at.slice(0, 10)}${w.by ? ` by ${w.by}` : ""}`);
    out.push({ kind: "skill_edit", text: `The skill was changed after it last worked${ver}${writes.length ? `: ${writes.join("; ")}` : ""}.` });
  }
  if (differs(G.app_version, B.app_version)) {
    out.push({ kind: "app_version", text: `The app was updated: version ${G.app_version} to ${B.app_version}.` });
  }
  const missing = B.missing_target === true || B.missing_target === 1;
  if (missing || differs(G.page_sig, B.page_sig)) {
    const step = B.failed_step !== null && B.failed_step !== undefined ? `step ${B.failed_step}` : "a step";
    const what = B.failed_step_text ? ` "${B.failed_step_text}"` : "";
    out.push({
      kind: "page",
      text: missing ? `The app's page changed: the target of ${step}${what} is no longer there.` : "The app's page looks different from the last time it worked.",
    });
  }
  if (differs(G.model, B.model)) out.push({ kind: "model", text: `The model changed: ${G.model} to ${B.model}.` });
  if (differs(G.kheira_version, B.kheira_version)) {
    out.push({ kind: "kheira_version", text: `Kheira was updated: ${G.kheira_version} to ${B.kheira_version}.` });
  }
  if (differs(G.machine, B.machine)) out.push({ kind: "machine", text: `It worked on ${G.machine} and failed on ${B.machine}.` });
  if (differs(G.inputs_hash, B.inputs_hash)) out.push({ kind: "inputs", text: "It ran with different inputs." });
  if (differs(G.via, B.via)) {
    out.push({ kind: "who_ran", text: `It worked when run by ${RAN_BY[G.via!] ?? G.via} and failed when run by ${RAN_BY[B.via!] ?? B.via}.` });
  }
  if (out.length === 0) out.push({ kind: "nothing", text: NOTHING_CHANGED });
  return out;
}

// ---------- projection (called from projection.ts applyEvent inside its transaction) ----------

export interface SkillHealthRow {
  skill: string;
  state: HealthState;
  wobbly: number;
  runs: number;
  good_runs: number;
  good_test_runs: number;
  bad_runs: number;
  last_run_at: string | null;
  last_good_run: string | null;
  first_bad_run: string | null;
  fails_in_row: number;
  same_fail_in_row: number;
  held_since: string | null;
  hold_fp: string | null;
  hold_lifted_at: string | null;
  last_working_hash: string | null;
  retired: number;
  cause: string | null;
  action: string | null;
  why: string | null;
  review_by: string | null;
  review_for: string | null;
  reviewed_at: string | null;
  needs_attention: number;
  updated_at: string;
}

export interface SkillFailureRow {
  skill: string;
  fp: string;
  first_at: string;
  last_at: string;
  count: number;
  last_run_id: string;
  error_code: string | null;
  error_text: string | null;
  failed_step: number | null;
  failed_step_text: string | null;
  skill_hash: string | null;
}

/** A skill_runs row (missing_target is 0/1). */
export type SkillRunRow = SkillRunLike & { skill: string; seq: number; judged: Judged; event_id: string };

function ensureHealth(db: NodeDb, skill: string, ts: string): void {
  db.stmt("INSERT INTO skill_health(skill, updated_at) VALUES (?, ?) ON CONFLICT(skill) DO NOTHING").run(skill, ts);
}

function payloadOf(ev: LedgerEvent): Record<string, unknown> {
  return ev.payload !== null && typeof ev.payload === "object" ? (ev.payload as Record<string, unknown>) : {};
}

function applyRun(db: NodeDb, ev: LedgerEvent, p: Record<string, unknown>): void {
  const r = runFromPayload(p, ev);
  if (r === null || r.skill === undefined) return;
  if (db.stmt("SELECT 1 AS x FROM skill_runs WHERE run_id = ?").get(r.run_id) !== undefined) return;
  const app = p.app !== null && typeof p.app === "object" ? (p.app as Record<string, unknown>) : {};
  const judged = judgedOf(r.result);
  db.stmt(
    "INSERT INTO skill_runs(run_id, skill, seq, at, skill_kind, steps_version, skill_hash, via, result, judged, fp, failed_step, " +
      "failed_step_text, error_code, error_text, page_sig, missing_target, app_name, app_origin, app_version, kheira_version, machine, " +
      "agent_id, turn_id, model, mission_id, task_id, inputs_hash, ms, event_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(
    r.run_id,
    r.skill,
    ev.seq,
    r.at,
    r.skill_kind ?? "learned",
    r.steps_version ?? null,
    r.skill_hash ?? null,
    r.via ?? null,
    r.result,
    judged,
    r.fp ?? "",
    r.failed_step ?? null,
    r.failed_step_text ?? null,
    r.error_code ?? null,
    r.error_text ?? null,
    r.page_sig ?? null,
    r.missing_target ? 1 : 0,
    str(app.name),
    str(app.origin),
    r.app_version ?? null,
    r.kheira_version ?? null,
    r.machine ?? null,
    str(p.agent_id) ?? str(ev.agent_id),
    str(p.turn_id),
    r.model ?? null,
    str(p.mission_id),
    str(p.task_id),
    r.inputs_hash ?? null,
    int(p.ms),
    ev.event_id,
  );
  if (r.fp) {
    db.stmt(
      "INSERT INTO skill_failures(skill, fp, first_at, last_at, count, last_run_id, error_code, error_text, failed_step, failed_step_text, skill_hash) " +
        "VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?) ON CONFLICT(skill, fp) DO UPDATE SET count = count + 1, " +
        "first_at = MIN(first_at, excluded.first_at), last_at = MAX(last_at, excluded.last_at), last_run_id = excluded.last_run_id, " +
        "error_text = excluded.error_text, failed_step_text = excluded.failed_step_text, skill_hash = excluded.skill_hash",
    ).run(r.skill, r.fp, r.at, r.at, r.run_id, r.error_code ?? null, r.error_text ?? null, r.failed_step ?? null, r.failed_step_text ?? null, r.skill_hash ?? null);
  }
  ensureHealth(db, r.skill, ev.ts);
  db.stmt(
    "UPDATE skill_health SET runs = runs + 1, good_runs = good_runs + ?, good_test_runs = good_test_runs + ?, bad_runs = bad_runs + ?, " +
      "last_run_at = CASE WHEN last_run_at IS NULL OR last_run_at < ? THEN ? ELSE last_run_at END WHERE skill = ?",
  ).run(judged === "good" ? 1 : 0, judged === "good" && isTestRun(r) ? 1 : 0, judged === "bad" ? 1 : 0, r.at, r.at, r.skill);
  refreshHealth(db, r.skill, ev.ts);
}

/** The runs kept for a skill, oldest first. */
export function skillRuns(db: NodeDb, skill: string): SkillRunRow[] {
  return db.stmt("SELECT * FROM skill_runs WHERE skill = ? ORDER BY seq").all(skill) as unknown as SkillRunRow[];
}

export function skillRun(db: NodeDb, runId: string): SkillRunRow | undefined {
  return db.stmt("SELECT * FROM skill_runs WHERE run_id = ?").get(runId) as unknown as SkillRunRow | undefined;
}

/** One skill's health row, or every row (worst first: flagged, then by name). */
export function skillHealth(db: NodeDb, skill: string): SkillHealthRow | undefined {
  return db.stmt("SELECT * FROM skill_health WHERE skill = ?").get(skill) as unknown as SkillHealthRow | undefined;
}

export function skillHealthList(db: NodeDb): SkillHealthRow[] {
  return db
    .stmt(
      "SELECT * FROM skill_health ORDER BY CASE state WHEN 'broken_after_working' THEN 0 WHEN 'never_worked' THEN 1 ELSE 2 END, needs_attention DESC, skill",
    )
    .all() as unknown as SkillHealthRow[];
}

/** A skill's failure groups, biggest first. */
export function skillFailures(db: NodeDb, skill: string): SkillFailureRow[] {
  return db.stmt("SELECT * FROM skill_failures WHERE skill = ? ORDER BY count DESC, last_at DESC").all(skill) as unknown as SkillFailureRow[];
}

/** whatChanged for a skill's current G and B (null when it has no good run or no bad run after it). */
export function whatChangedFor(db: NodeDb, skill: string, writesBetween: readonly SkillWrite[] = []): Change[] | null {
  const h = skillHealth(db, skill);
  if (!h?.last_good_run || !h.first_bad_run) return null;
  const G = skillRun(db, h.last_good_run);
  const B = skillRun(db, h.first_bad_run);
  return G && B ? whatChanged(G, B, writesBetween) : null;
}

/**
 * Design 5.4 point 2, the fact the guard reads: held = the 2 newest judged runs failed with the same fp and nothing changed
 * between them (same skill_hash, same app_version), newer than the last skill_hold_lifted. Learned skills only (a text skill's
 * signal is weak, it is never held). The newer of the two gives held_since.
 */
function holdOf(runs: readonly SkillRunRow[], h: Health, liftedAt: string | null): { since: string; fp: string } | null {
  if (h.same_fail_in_row < DROP_AFTER) return null;
  const judged = runs.filter((r) => r.judged !== "");
  const b2 = judged[judged.length - 1]!;
  const b1 = judged[judged.length - 2]!;
  if ((b2.skill_kind ?? "learned") !== "learned") return null;
  if ((b1.skill_hash ?? "") !== (b2.skill_hash ?? "") || (b1.app_version ?? "") !== (b2.app_version ?? "")) return null;
  if (liftedAt !== null && b2.at <= liftedAt) return null;
  return { since: b2.at, fp: b2.fp ?? "" };
}

/** Recompute one skill's health from its kept rows and counters, keep the hold and the review in step, prune old rows. */
function refreshHealth(db: NodeDb, skill: string, ts: string): void {
  ensureHealth(db, skill, ts);
  const cur = skillHealth(db, skill)!;
  const runs = skillRuns(db, skill);
  const h = healthOf(runs, { retired: cur.retired === 1, goodRuns: cur.good_runs, goodTestRuns: cur.good_test_runs, badRuns: cur.bad_runs });
  const hold = h.state === "retired" ? null : holdOf(runs, h, cur.hold_lifted_at);
  const heldSince = hold === null ? null : cur.held_since !== null && cur.hold_fp === hold.fp ? cur.held_since : hold.since;
  // a review belongs to one first bad run: a new streak (or a working skill) drops it
  const staleReview = cur.review_for !== null && cur.review_for !== h.first_bad_run;
  db.stmt(
    "UPDATE skill_health SET state = ?, wobbly = ?, last_good_run = ?, first_bad_run = ?, fails_in_row = ?, same_fail_in_row = ?, " +
      "held_since = ?, hold_fp = ?, last_working_hash = COALESCE(?, last_working_hash), updated_at = ? WHERE skill = ?",
  ).run(
    h.state,
    h.wobbly ? 1 : 0,
    h.last_good_run,
    h.first_bad_run,
    h.fails_in_row,
    h.same_fail_in_row,
    heldSince,
    hold?.fp ?? null,
    h.last_working_hash,
    ts,
    skill,
  );
  if (staleReview) {
    db.stmt(
      "UPDATE skill_health SET cause = NULL, action = NULL, why = NULL, review_by = NULL, review_for = NULL, reviewed_at = NULL, needs_attention = 0 WHERE skill = ?",
    ).run(skill);
  }
  if (runs.length > RUNS_KEPT) prune(db, skill, h);
}

/** Keep the newest RUNS_KEPT rows, the last good run, the first bad run and the first run of every fp; group counts stay. */
function prune(db: NodeDb, skill: string, h: Health): void {
  db.stmt(
    "DELETE FROM skill_runs WHERE skill = ? AND run_id NOT IN (SELECT run_id FROM skill_runs WHERE skill = ? ORDER BY seq DESC LIMIT ?) " +
      "AND run_id NOT IN (?, ?) AND NOT (fp <> '' AND seq = (SELECT MIN(s2.seq) FROM skill_runs s2 WHERE s2.skill = skill_runs.skill AND s2.fp = skill_runs.fp))",
  ).run(skill, skill, RUNS_KEPT, h.last_good_run ?? "", h.first_bad_run ?? "");
}

function applyReview(db: NodeDb, ev: LedgerEvent, p: Record<string, unknown>): void {
  const skill = str(p.skill);
  const forRun = str(p.first_bad_run);
  const action = str(p.action);
  if (skill === null || forRun === null || action === null) return;
  const cur = skillHealth(db, skill);
  if (cur === undefined || cur.first_bad_run !== forRun) return; // a review of an older streak is stale
  db.stmt(
    "UPDATE skill_health SET cause = ?, action = ?, why = ?, review_by = ?, review_for = ?, reviewed_at = ?, needs_attention = ?, updated_at = ? WHERE skill = ?",
  ).run(
    (str(p.cause) ?? "").slice(0, 200),
    action,
    str(p.why),
    str(p.by),
    forRun,
    ev.ts,
    action === "needs_attention" ? 1 : 0,
    ev.ts,
    skill,
  );
}

function applyHoldLifted(db: NodeDb, ev: LedgerEvent, p: Record<string, unknown>): void {
  const skill = str(p.skill);
  if (skill === null) return;
  ensureHealth(db, skill, ev.ts);
  db.stmt("UPDATE skill_health SET hold_lifted_at = ?, held_since = NULL, hold_fp = NULL, updated_at = ? WHERE skill = ?").run(ev.ts, ev.ts, skill);
}

/** skill_write: archive retires a skill (its runs stay); a create brings it back. Other writes show up in whatChanged. */
function applyWrite(db: NodeDb, ev: LedgerEvent, p: Record<string, unknown>): void {
  const skill = str(p.skill);
  const op = str(p.op);
  if (skill === null || (op !== "archive" && op !== "create")) return;
  if (op === "create" && skillHealth(db, skill) === undefined) return;
  ensureHealth(db, skill, ev.ts);
  db.stmt("UPDATE skill_health SET retired = ? WHERE skill = ?").run(op === "archive" ? 1 : 0, skill);
  refreshHealth(db, skill, ev.ts);
}

/** The skill health rows one event makes or changes (projection.ts applyEvent). */
export function applySkillEvent(db: NodeDb, ev: LedgerEvent): void {
  const p = payloadOf(ev);
  if (ev.kind === "skill_run") applyRun(db, ev, p);
  else if (ev.kind === "skill_health_review") applyReview(db, ev, p);
  else if (ev.kind === "skill_hold_lifted") applyHoldLifted(db, ev, p);
  else if (ev.kind === "skill_write") applyWrite(db, ev, p);
}
