// C14 (Kheira v1.1.0 M13c): the `health_rollback` background job. docs/78-v110-design.md 5.4 point 3, 6.2 (job kinds), 6.4
// (risky changes only when not in use, in the background agent's own labelled pane, listed afterwards) and 6.9 'C14'.
// The background agent never opens a pane or a skill file of its own: it asks aux-node (bus `skill.in_use`, then
// `learn.health_rollback {skill}`), where mission/src/learn/rollback.ts rollbackSkill runs against the learn service, the
// panes and the ledger. A skill in use, or one that changed while it was tested, makes the job fail softly so the queue tries
// it again at the next idle time (design 6.3: stopped/waiting is not a lost update). Nothing here reaches the chat.
// Reuse: the shape of jobs.ts runMigrateSkillFormatJob (the in-use check through bus skill.in_use, a soft fail to retry).
// Only type imports: the job is tested from mission/src/learn/rollback.test.ts too (agent-runtime runs src/*.test.ts only).

import type { JobRunner } from "../jobs.ts";

/** What aux-node answers for `learn.health_rollback` (mission/src/learn/rollback.ts RollbackOutcome). */
export interface HealthRollbackAnswer {
  status: "rolled_back" | "needs_attention" | "waiting" | "skipped";
  skill?: string;
  reason?: string;
  line?: string;
  from_version?: number;
  version?: number;
}

export const HEALTH_ROLLBACK_METHOD = "learn.health_rollback";

export const runHealthRollbackJob: JobRunner = async (env, ctx) => {
  const skill = ctx.job.ref;
  if (!skill) return { status: "skipped", changes: [], error: "no skill named" };
  if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
  const inUse = await env.bus.request<{ in_use?: boolean }>("skill.in_use", { skill }).catch(() => ({ in_use: true }));
  ctx.touch();
  if (inUse?.in_use !== false) return { status: "failed", changes: [], error: `${skill} is in use: tried again later` };
  if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
  const r = await env.bus.request<HealthRollbackAnswer>(HEALTH_ROLLBACK_METHOD, { skill, job_id: ctx.job.job_id });
  ctx.touch();
  switch (r?.status) {
    case "rolled_back":
      return { status: "done", changes: [(r.line ?? `rolled ${skill} back to version ${r.from_version ?? "?"}`).slice(0, 200)] };
    case "needs_attention":
      return { status: "done", changes: [(r.line ?? `${skill} needs you: ${r.reason ?? "no reason kept"}`).slice(0, 200)] };
    case "waiting":
      return { status: "failed", changes: [], error: `${skill}: ${r.reason ?? "waiting"}; tried again later` };
    case "skipped":
      return { status: "skipped", changes: [], error: r.reason ?? "nothing to roll back" };
    default:
      return { status: "failed", changes: [], error: "aux-node gave no rollback answer" };
  }
};

/** The runner to add to the background runtime's job kinds (runtime.ts `runners`, jobs.ts JOB_RUNNERS). */
export const HEALTH_ROLLBACK_RUNNERS = Object.freeze({ health_rollback: runHealthRollbackJob });
