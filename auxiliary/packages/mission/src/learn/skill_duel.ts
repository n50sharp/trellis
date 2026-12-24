// K1 skill duel: exploring never overwrites a clean working skill unless the new candidate tests clearly better.
// CLEAN = test.status is "working" AND the skill's run records (skill_run.ts recordRun) have no failed run for the current
// steps_version. When CLEAN, both old and candidate are verified twice on the same pane with the same inputs; judgeDuel
// keeps the old skill on any failure, tie, or unacceptable regression, and promotes the new one only when clearly better.
// Reuse: aux-sdk/src/fingerprint.ts skillHash (no second hash), learn/skilltest.ts unsafeReason, health_guard.ts SqlGet pattern.

import { skillHash } from "../../../aux-sdk/src/fingerprint.ts";
import { unsafeReason } from "./skilltest.ts";
import type { LearnedSkillData, SkillTest } from "./types.ts";

export const DUEL_RUNS = 2;

export type SkillWay = "tool" | "api" | "read" | "address" | "click";

export interface SkillRunCheck {
  result?: string;
  outcome?: string;
  ms?: number | null;
  skill_hash?: string | null;
  steps_version?: number | null;
}

export interface DuelSide {
  passes: number;
  total: number;
  ms: readonly number[];
  steps: number;
  way: SkillWay;
}

export interface DuelVerdict {
  winner: "old" | "new";
  reason: string;
  oldMs: number;
  newMs: number;
}

export interface DuelSideStats {
  steps: number;
  ms: number;
  passes: number;
}

export interface DuelOutcome {
  winner: "old" | "new";
  old: DuelSideStats;
  new: DuelSideStats;
  reason: string;
  summary: string;
}

export interface SqlAll {
  stmt(sql: string): { all(...params: unknown[]): unknown[] };
}

/** Indexed reader of a skill's run records from node.db skill_runs; never throws. */
export function skillRunsReader(db: SqlAll): (skill: string) => SkillRunCheck[] {
  return (skill) => {
    try {
      return db.stmt("SELECT result, ms, skill_hash, steps_version FROM skill_runs WHERE skill = ? ORDER BY seq").all(skill) as SkillRunCheck[];
    } catch {
      return [];
    }
  };
}

const WAY_RANK: Record<SkillWay, number> = { tool: 4, api: 4, read: 3, address: 2, click: 1 };

export function wayRank(way: SkillWay): number {
  return WAY_RANK[way];
}

export function wayOfSkill(d: Pick<LearnedSkillData, "tool" | "direct" | "steps" | "goal">): SkillWay {
  if (d.tool && d.tool.steps.length > 0) return d.tool.via === "api" ? "api" : "tool";
  if (d.goal?.check?.kind === "data") return "read";
  if (d.direct || (d.steps.length > 0 && d.steps.every((s) => s.kind === "navigate"))) return "address";
  return "click";
}

export function medianMs(ms: readonly number[]): number {
  if (ms.length === 0) return 0;
  const s = [...ms].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 === 1 ? s[mid]! : (s[mid - 1]! + s[mid]!) / 2;
}

function runMatchesVersion(r: SkillRunCheck, version: number, currentHash: string | undefined): boolean {
  if (r.steps_version !== undefined && r.steps_version !== null) return r.steps_version === version;
  if (currentHash !== undefined && r.skill_hash) return r.skill_hash === currentHash;
  return version === 1 && !r.skill_hash;
}

/** True iff the skill's test status is working and no failed run is recorded for its current steps_version. */
export function isCleanSkill(data: LearnedSkillData, runs: readonly SkillRunCheck[] = [], skillText?: string): boolean {
  if (data.test?.status !== "working") return false;
  const version = data.steps_version ?? 1;
  const currentHash = skillText !== undefined ? skillHash(skillText, "learned") : undefined;
  for (const r of runs) {
    const res = r.result ?? r.outcome;
    if (res !== "failed" && res !== "needs_agent") continue;
    if (runMatchesVersion(r, version, currentHash)) return false;
  }
  return true;
}

/** Pure duel judge: candidate must pass all runs; wins only if better on ms (>=10%), steps, or way without regressing on the others. */
export function judgeDuel(oldSide: DuelSide, newSide: DuelSide): DuelVerdict {
  const oldMs = medianMs(oldSide.ms);
  const newMs = medianMs(newSide.ms);
  const keep = (reason: string): DuelVerdict => ({ winner: "old", reason, oldMs, newMs });
  const promote = (reason: string): DuelVerdict => ({ winner: "new", reason, oldMs, newMs });

  if (newSide.total === 0 || newSide.passes < newSide.total) {
    return keep(`the new path passed ${newSide.passes} of ${newSide.total} runs`);
  }
  if (oldSide.passes < oldSide.total) {
    return promote(`passed all ${newSide.total} runs while the old skill passed ${oldSide.passes} of ${oldSide.total}`);
  }

  const oldRank = wayRank(oldSide.way);
  const newRank = wayRank(newSide.way);
  if (newRank < oldRank) return keep(`uses a less robust way (${newSide.way} vs ${oldSide.way})`);
  if (newSide.steps > oldSide.steps + 1) return keep(`takes more steps (${newSide.steps} vs ${oldSide.steps})`);
  const msWorse = oldMs > 0 ? newMs * 10 > oldMs * 11 : newMs > 0;
  if (msWorse) return keep(`ran slower (${Math.round(newMs)} ms vs ${Math.round(oldMs)} ms)`);

  const wins: string[] = [];
  if (newRank > oldRank) wins.push(`more robust (${newSide.way} vs ${oldSide.way})`);
  if (newSide.steps < oldSide.steps) wins.push(`fewer steps (${newSide.steps} vs ${oldSide.steps})`);
  if (oldMs > 0 && newMs * 10 <= oldMs * 9) wins.push(`faster (${Math.round(newMs)} ms vs ${Math.round(oldMs)} ms)`);

  if (wins.length === 0) return keep("tied with the existing working skill");
  return promote(wins.join(", "));
}

export function duelKeptSummary(title: string, oldSide: DuelSideStats, newSide: DuelSideStats, reason: string): string {
  return `Kept ${title} as it is (${oldSide.steps} steps, ${Math.round(oldSide.ms)} ms, ${oldSide.passes}/${DUEL_RUNS} passed) over the new path (${newSide.steps} steps, ${Math.round(newSide.ms)} ms, ${newSide.passes}/${DUEL_RUNS} passed): ${reason}.`;
}

export function duelWinnerReason(oldSide: DuelSideStats, newSide: DuelSideStats, verdict: DuelVerdict): string {
  return `passed ${newSide.passes}/${DUEL_RUNS} duel runs (${newSide.steps} steps, ${Math.round(newSide.ms)} ms vs old ${oldSide.steps} steps, ${Math.round(oldSide.ms)} ms: ${verdict.reason})`;
}

export async function runSkillDuel(o: {
  title: string;
  oldData: LearnedSkillData;
  newData: LearnedSkillData;
  appOpen: boolean;
  verify: (data: LearnedSkillData, inputs?: Record<string, string>) => Promise<SkillTest>;
  now: () => number;
}): Promise<DuelOutcome> {
  const oldSteps = o.oldData.steps.length;
  const newSteps = o.newData.steps.length;
  const untouched = (reason: string): DuelOutcome => {
    const oldStats: DuelSideStats = { steps: oldSteps, ms: 0, passes: 0 };
    const newStats: DuelSideStats = { steps: newSteps, ms: 0, passes: 0 };
    return { winner: "old", old: oldStats, new: newStats, reason, summary: `Kept ${o.title} as it is: ${reason}.` };
  };

  if (!o.appOpen) return untouched("the app is not open in this pane");
  const unsafe = unsafeReason(o.oldData) ?? unsafeReason(o.newData);
  if (unsafe) return untouched(`unsafe to test (${unsafe})`);

  const inputs = o.oldData.inputs?.length
    ? Object.fromEntries(o.oldData.inputs.map((i) => [i.name, i.example]))
    : undefined;

  const sample = async (data: LearnedSkillData): Promise<{ passes: number; ms: number[] }> => {
    let passes = 0;
    const ms: number[] = [];
    for (let i = 0; i < DUEL_RUNS; i++) {
      const t0 = o.now();
      const res = await o.verify(data, inputs);
      ms.push(Math.max(0, o.now() - t0));
      if (res.status === "working") passes++;
    }
    return { passes, ms };
  };

  let oldRun: { passes: number; ms: number[] };
  let newRun: { passes: number; ms: number[] };
  try {
    oldRun = await sample(o.oldData);
    newRun = await sample(o.newData);
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e);
    return untouched(`a test run failed (${msg.slice(0, 120)})`);
  }

  const oldSide: DuelSide = { passes: oldRun.passes, total: DUEL_RUNS, ms: oldRun.ms, steps: oldSteps, way: wayOfSkill(o.oldData) };
  const newSide: DuelSide = { passes: newRun.passes, total: DUEL_RUNS, ms: newRun.ms, steps: newSteps, way: wayOfSkill(o.newData) };
  const verdict = judgeDuel(oldSide, newSide);
  const oldStats: DuelSideStats = { steps: oldSteps, ms: verdict.oldMs, passes: oldRun.passes };
  const newStats: DuelSideStats = { steps: newSteps, ms: verdict.newMs, passes: newRun.passes };

  if (verdict.winner === "old") {
    return { winner: "old", old: oldStats, new: newStats, reason: verdict.reason, summary: duelKeptSummary(o.title, oldStats, newStats, verdict.reason) };
  }
  return { winner: "new", old: oldStats, new: newStats, reason: duelWinnerReason(oldStats, newStats, verdict), summary: "" };
}
