// C14 (Kheira v1.1.0 M13c): roll a learned skill back only when the old version passes. docs/78-v110-design.md 5.4 point 3,
// 5.7 C14, 6.4 (risky changes: only when not in use, safe writes, listed afterwards) and 6.9 'C14' (the health_rollback job
// of the background agent; agent-runtime/src/background/jobs/health_rollback.ts asks aux-node, which runs rollbackSkill here).
// Owner's words (CHANGELOG R186, Cheng 9 Dec): "Need something to monitor and review why certain skill work but failed to work
// later. Cleaning multiple failure is important."
//
// For a learned skill that is broken after working and whose skill text changed since its last good run G:
//   candidate = the kept steps of G's steps version (references/steps-v<k>.json, D97 repair keeps them);
//   only when the skill is not in use, only a safe skill (unsafeReason empty for the current AND the old steps), only in a pane
//   labelled "Background work · <machine>" that already shows the app (never opens an app, never an owner tab);
//   service.verify(id, pane, {data: candidate}) test-runs the old steps without writing anything;
//   passes -> service.rollbackTo writes version n+1 = the old steps (the current ones kept first as steps-v<n>.json),
//             one `skill_write {op: "rollback"}` with before/after hashes, and the owner line;
//   fails or cannot be tested -> nothing changes, one `skill_health_review {action: needs_attention}` with the reason.
// Text skills are never rolled back here (skills/src/versions.ts keeps their before-bytes for the owner). Nothing deletes.
//
// Reuse (owner rule):
// - Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) tools/skill_ledger.py rollback_entry: check everything the
//   restore needs BEFORE any change (here: the kept steps file reads and parses, the pane is there, the old steps pass), and
//   keep the current state first (rollbackTo writes steps-v<n>.json before SKILL.md), so the rollback itself is undoable.
// - Kheira service.ts saveRepair (the write order), verify + pane_turn.ts inPaneTurn (one test per pane, R151), repair.ts
//   keptStepsPath / keptStepsText, aux-sdk fingerprint.ts skillHash, memory/src/skill_runs.ts (C12) skill_health facts.

import type { SkillHealthReviewPayload } from "../../../aux-sdk/src/types.ts";
import { keptStepsPath } from "./repair.ts";
import { originOf, type LearnService } from "./service.ts";
import { unsafeReason } from "./skilltest.ts";
import type { LearnedSkillData, SkillTest } from "./types.ts";
import type { SqlGet } from "./health_guard.ts";

/** The pane label of the background agent (aux-node background.ts backgroundLabel; the same words). */
export function backgroundPaneLabel(machine: string): string {
  return `Background work · ${machine}`;
}

/** What the projection knows for a rollback decision (skill_health + its last good run G). */
export interface RollbackFacts {
  state: string;
  skill_kind?: string | null;
  /** skill_hash of G. */
  last_working_hash: string | null;
  /** steps_version of G. */
  good_steps_version: number | null;
  /** When G ran (ISO). */
  good_at: string | null;
  first_bad_run: string | null;
}

export const ROLLBACK_FACTS_SQL =
  "SELECT h.state AS state, g.skill_kind AS skill_kind, h.last_working_hash AS last_working_hash, g.steps_version AS good_steps_version, " +
  "g.at AS good_at, h.first_bad_run AS first_bad_run FROM skill_health h LEFT JOIN skill_runs g ON g.run_id = h.last_good_run WHERE h.skill = ?";

/** The one read of the rollback facts (indexed by primary keys); undefined when none or the read failed. */
export function rollbackFactsReader(db: SqlGet): (skill: string) => RollbackFacts | undefined {
  return (skill) => {
    try {
      return (db.stmt(ROLLBACK_FACTS_SQL).get(skill) as RollbackFacts | undefined) ?? undefined;
    } catch {
      return undefined;
    }
  };
}

/** A pane of this machine as the pane list gives it. */
export interface RollbackPane {
  pane_id: string;
  origin: string;
  label?: string;
}

export interface RollbackDeps {
  service: Pick<LearnService, "get" | "verify" | "rollbackTo" | "textHash">;
  facts: (skill: string) => RollbackFacts | undefined;
  /** Design 6.4 inUse (aux-node background_gate.ts inUse(`skill:<id>`)): a run, test or repair of it is in flight. */
  inUse: (skill: string) => boolean;
  panes: () => readonly RollbackPane[];
  machine: string;
  /** The text of a kept file of the skill (references/steps-v<k>.json), or undefined when it is not there. */
  readKept: (skill: string, relPath: string) => Promise<string | undefined>;
  /** Appends one ledger event (skill_write, skill_health_review). Awaited: the change is listed only once it is recorded. */
  append: (kind: string, payload: Record<string, unknown>) => Promise<unknown> | unknown;
  /** One test run's time limit (ms, default 60 s). */
  limitMs?: number;
  signal?: AbortSignal;
}

export type RollbackOutcome =
  | { status: "rolled_back"; skill: string; from_version: number; version: number; line: string }
  | { status: "needs_attention"; skill: string; reason: string; line: string }
  /** in use, or it changed while it was tested: nothing changed, the job tries again at the next idle time */
  | { status: "waiting"; skill: string; reason: string }
  /** nothing to roll back (not broken after working, a text skill, no older version, the skill did not change) */
  | { status: "skipped"; skill: string; reason: string };

/** The owner line of a rollback (design 5.4). */
export function rolledBackWords(title: string, workedAt: string | null): string {
  const d = workedAt ? ` on ${workedAt.slice(0, 10)}` : "";
  return `I rolled ${title} back to the version that worked${d}.`;
}

/** The kept steps of version k as a full skill (the rest of the skill as it is now). Undefined when the file does not parse. */
export function candidateOf(cur: LearnedSkillData, keptText: string, version: number): LearnedSkillData | undefined {
  let k: { steps?: unknown; goal?: unknown; start_url?: unknown; direct?: unknown };
  try {
    k = JSON.parse(keptText) as typeof k;
  } catch {
    return undefined;
  }
  if (!k || !Array.isArray(k.steps) || k.steps.length === 0) return undefined;
  const { direct: _d, test: _t, ...rest } = cur;
  return {
    ...rest,
    steps: k.steps as LearnedSkillData["steps"],
    ...(k.goal && typeof k.goal === "object" ? { goal: k.goal as LearnedSkillData["goal"] } : {}),
    ...(typeof k.start_url === "string" ? { start_url: k.start_url } : {}),
    ...(k.direct && typeof k.direct === "object" ? { direct: k.direct as LearnedSkillData["direct"] } : {}),
    steps_version: version,
  };
}

/**
 * Design 5.4 point 3 + 6.4: the guarded rollback of one learned skill. Never opens an app, never uses an owner tab, never
 * deletes. Throws only when the ledger append itself fails (the job then fails and is tried again).
 */
export async function rollbackSkill(d: RollbackDeps, skill: string): Promise<RollbackOutcome> {
  const f = d.facts(skill);
  if (!f || f.state !== "broken_after_working") return { status: "skipped", skill, reason: "it is not broken after working" };
  if (f.skill_kind === "text") return { status: "skipped", skill, reason: "a text skill is never rolled back automatically" };
  let cur: Awaited<ReturnType<LearnService["get"]>>;
  try {
    cur = await d.service.get(skill);
  } catch {
    return { status: "skipped", skill, reason: "the skill is not there any more" };
  }
  const k = f.good_steps_version;
  const n = cur.data.steps_version ?? 1;
  if (!f.last_working_hash || k === null || k === undefined || k >= n) return { status: "skipped", skill, reason: "no older version that worked is kept" };
  if (d.inUse(skill)) return { status: "waiting", skill, reason: "the skill is in use" };

  const attention = async (reason: string): Promise<RollbackOutcome> => {
    const p: SkillHealthReviewPayload = { skill, first_bad_run: f.first_bad_run ?? "", cause: `rollback not done: ${reason}`.slice(0, 200), action: "needs_attention", why: reason, by: "rules" };
    await d.append("skill_health_review", p as unknown as Record<string, unknown>);
    return { status: "needs_attention", skill, reason, line: `${cur.info.title} needs you: ${reason}.` };
  };

  // Hermes rollback_entry: everything the restore needs is checked before any change
  const keptText = await d.readKept(skill, keptStepsPath(k)).catch(() => undefined);
  const cand = keptText === undefined ? undefined : candidateOf(cur.data, keptText, k);
  if (!cand) return attention(`the version that worked (version ${k}) is not kept, so I cannot roll back`);
  const unsafe = unsafeReason(cur.data) ?? unsafeReason(cand);
  if (unsafe) return attention(`it could change data (${unsafe}), so I did not test the older version; tell me in chat if you want it rolled back`);
  const label = backgroundPaneLabel(d.machine);
  const origin = originOf(cur.info.app.origin);
  const pane = d.panes().find((p) => p.label === label && originOf(p.origin) === origin);
  if (!pane) return attention(`open ${cur.info.app.name} in the "${label}" pane so I can test the older version`);

  // the skill text as it was decided on: rollbackTo writes nothing when it changed while the older version was tested
  const beforeHash = d.service.textHash(skill);
  let t: SkillTest;
  try {
    t = await d.service.verify(skill, pane.pane_id, { data: cand, limitMs: d.limitMs ?? 60_000, via: "test", ...(d.signal ? { signal: d.signal } : {}) });
  } catch (e) {
    return attention(`the test of the older version stopped: ${(e as Error).message}`.slice(0, 200));
  }
  // design 6.4: re-check in use and that nothing changed while it was tested
  if (d.signal?.aborted) return { status: "waiting", skill, reason: "stopped" };
  if (d.inUse(skill)) return { status: "waiting", skill, reason: "the skill came into use while it was tested" };
  if (t.status !== "working") {
    if (t.status === "untested") return attention(`I could not test the older version: ${t.reason ?? "no reason kept"}`);
    return attention(`the older version fails too (${(t.reason ?? "no reason kept").slice(0, 120)})`);
  }
  const w = await d.service.rollbackTo(skill, cand, { fromVersion: k, ...(beforeHash ? { expectHash: beforeHash } : {}) }).catch(() => undefined);
  if (!w) return { status: "waiting", skill, reason: "the skill changed while the older version was tested" };
  await d.append("skill_write", { skill, op: "rollback", diff_ref: keptStepsPath(n), version: String(w.version), from_version: k, before_hash: w.before_hash, after_hash: w.after_hash });
  return { status: "rolled_back", skill, from_version: k, version: w.version, line: rolledBackWords(cur.info.title, f.good_at) };
}
