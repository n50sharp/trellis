// C14 (Kheira v1.1.0 M13c): stop retrying the same failure. docs/78-v110-design.md 5.4 point 2, 5.7 C14, 6.1 (the guard is
// one indexed read of skill_health inside the run; nothing else runs in the turn) and 6.9 'C14'. Owner's words (CHANGELOG
// R186, Cheng 9 Dec): "Cleaning multiple failure is important."
//
// held = the 2 newest judged runs failed with the same failure fingerprint and nothing changed between them (same skill_hash,
// same app_version), newer than the last skill_hold_lifted. The projection (memory/src/skill_runs.ts holdOf, C12) keeps that
// fact as skill_health.held_since / hold_fp; this guard reads it once per run and checks what changed since:
// - a held agent / mission / fast_route run does not run: it returns HELD_WORDS and writes one skill_run {result: held};
// - an owner run is never held (it runs, with OWNER_RETRY_WORDS); test / check-up / arrival test runs are how a hold clears;
// - the hold lifts on a skill change (hash), a working test (the projection: a good run ends the streak), an app version
//   change, skill_hold_lifted (Try again from chat, C9) or after REOPEN_AFTER_MS (7 days);
// - text skills are never held (their signal is weak, design 5.4: health is shown only).
//
// Reuse (owner rule): Kheira REOPEN_AFTER_MS (explore_skill.ts / memory skill_runs.ts: the same 7 days, one rule) and the C12 projection's
// holdOf fact (the hold is computed once, in the projection, from the ledger; this file only reads it). Hermes v1.0 has no
// run guard of this kind (tools/skill_usage.py counts uses, agent/tool_guardrails.py guards tool calls by name, not by a
// failure fingerprint), so nothing there fits.

// the projection's own 7 days (memory/src/skill_runs.ts, the same value as explore_skill.ts REOPEN_AFTER_MS); not imported
// from explore_skill.ts, which loads the agent runtime's review module: too heavy for a read inside a run
import { REOPEN_AFTER_MS } from "../../../memory/src/skill_runs.ts";
import type { SkillHoldLiftReason, SkillRunVia } from "../../../aux-sdk/src/types.ts";

export { REOPEN_AFTER_MS };

/** What the projection knows of a skill's hold (skill_health + the failure group of hold_fp + that group's last run). */
export interface HoldFacts {
  /** ISO time of the second same failure; null = not held. */
  held_since: string | null;
  hold_fp: string | null;
  /** skill_hash and app_version of the held failures (the group's last run). */
  skill_hash?: string | null;
  app_version?: string | null;
  error_text?: string | null;
  failed_step?: number | null;
  failed_step_text?: string | null;
}

/** One indexed read: the hold facts of one skill, or undefined (no row, or the read failed). */
export type HoldRead = (skill: string) => HoldFacts | undefined;

/** The smallest SQLite handle the read needs (memory/src/db.ts NodeDb satisfies it; no dependency on @trellis/memory). */
export interface SqlGet {
  stmt(sql: string): { get(...params: unknown[]): unknown };
}

/**
 * The one indexed read (design 6.1 (c)): skill_health by its primary key, joined to the failure group of its hold_fp (primary
 * key skill, fp) and that group's last run (primary key run_id). Never throws: a failed read says "not held" (a wrong hold
 * blocks a good skill; a missed hold only costs one more run).
 */
export const HOLD_SQL =
  "SELECT h.held_since AS held_since, h.hold_fp AS hold_fp, f.skill_hash AS skill_hash, r.app_version AS app_version, " +
  "f.error_text AS error_text, f.failed_step AS failed_step, f.failed_step_text AS failed_step_text " +
  "FROM skill_health h LEFT JOIN skill_failures f ON f.skill = h.skill AND f.fp = h.hold_fp " +
  "LEFT JOIN skill_runs r ON r.run_id = f.last_run_id WHERE h.skill = ?";

export function holdReader(db: SqlGet): HoldRead {
  return (skill) => {
    try {
      const row = db.stmt(HOLD_SQL).get(skill) as HoldFacts | undefined;
      return row ?? undefined;
    } catch {
      return undefined;
    }
  };
}

/** Who may be held: the agent's own runs. The owner is never held; test runs are how a hold clears. */
const HOLDABLE: ReadonlySet<SkillRunVia> = new Set<SkillRunVia>(["agent", "mission", "fast_route"]);

export interface GuardInput {
  skill: string;
  via: SkillRunVia;
  kind?: "learned" | "text";
  /** skill_hash of the skill as it is now (12 hex); absent = unknown (then a hash change cannot lift the hold). */
  skill_hash?: string;
  /** The app's version now, only when known (never guessed). */
  app_version?: string;
  now: number;
}

export interface HeldInfo {
  since: string;
  fp: string;
  error_text?: string;
  failed_step?: { index: number; text?: string };
}

export type GuardVerdict =
  | { run: true; lifted?: SkillHoldLiftReason; fp?: string; since?: string; note?: string }
  | { run: false; held: HeldInfo; message: string };

/** Design 5.4: the plain line a held run answers with. */
export function heldWords(error?: string | null): string {
  const e = (error ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
  return `This skill failed the same way twice${e ? ` (${e})` : ""}. Do the goal yourself with pane_act (your finish repairs the skill), or tell the owner.`;
}

/** Design 5.4: an owner run of a held skill runs, with this line. */
export const OWNER_RETRY_WORDS = "This failed the same way twice, trying once more as you asked.";

/** A hold that the facts and the skill as it is now say still stands (null = not held, with why it lifted when it did). */
function standing(f: HoldFacts | undefined, i: GuardInput): { held: false; lifted?: SkillHoldLiftReason } | { held: true } {
  if (!f || !f.held_since || !f.hold_fp) return { held: false };
  const since = Date.parse(f.held_since);
  if (Number.isFinite(since) && i.now - since >= REOPEN_AFTER_MS) return { held: false, lifted: "expired" };
  if (i.skill_hash && f.skill_hash && i.skill_hash !== f.skill_hash) return { held: false, lifted: "skill_changed" };
  if (i.app_version && f.app_version && i.app_version !== f.app_version) return { held: false, lifted: "app_changed" };
  return { held: true };
}

/**
 * Design 5.4 point 2: may this run go ahead? Pure and microseconds once `read` answered (the read is the one indexed read).
 * A text skill is never held. A hold that lifted (7 days, skill or app changed) runs and names the reason, so the caller writes
 * one skill_hold_lifted (the projection then needs two new same failures to hold again).
 */
export function mayRun(read: HoldRead | undefined, i: GuardInput): GuardVerdict {
  if (i.kind === "text" || !read) return { run: true };
  let f: HoldFacts | undefined;
  try {
    f = read(i.skill);
  } catch {
    f = undefined;
  }
  const s = standing(f, i);
  if (!s.held) return s.lifted ? { run: true, lifted: s.lifted, fp: f!.hold_fp!, since: f!.held_since! } : { run: true };
  if (i.via === "owner") return { run: true, note: OWNER_RETRY_WORDS };
  if (!HOLDABLE.has(i.via)) return { run: true };
  const held: HeldInfo = {
    since: f!.held_since!,
    fp: f!.hold_fp!,
    ...(f!.error_text ? { error_text: f!.error_text } : {}),
    ...(typeof f!.failed_step === "number" ? { failed_step: { index: f!.failed_step, ...(f!.failed_step_text ? { text: f!.failed_step_text } : {}) } } : {}),
  };
  return { run: false, held, message: heldWords(f!.error_text) };
}

/** Is this skill held for an agent run now (fast_route's pick filter; same rules as mayRun with via fast_route). */
export function isHeld(read: HoldRead | undefined, skill: string, now: number, current?: { skill_hash?: string; app_version?: string }): boolean {
  return !mayRun(read, { skill, via: "fast_route", now, ...(current?.skill_hash ? { skill_hash: current.skill_hash } : {}), ...(current?.app_version ? { app_version: current.app_version } : {}) }).run;
}
