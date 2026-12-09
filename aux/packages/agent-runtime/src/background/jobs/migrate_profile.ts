// v1.1.0 C8 (docs/78-v110-design.md 1 M4 "Profile migration", 6.1 row M4 C8, 6.2 job kinds, 6.9 'C8'): the one-time
// `migrate_profile` background job (aux-node queues it at install, memory/src/projection.ts INSTALL_KINDS). The background agent
// never reads another agent's home (sandbox rule, 6.2): it asks aux-node (bus `owner.migrate`), where
// aux-node/src/owner_profile.ts mergeUserCopies backs up every USER.md, takes the union, drops exact duplicates, keeps
// everything when over budget (flag, no cut) and appends one memory_write. An agent in a turn makes aux-node answer E_CONFLICT,
// so the job fails softly and the queue tries it again at the next idle time. Until it is done, userWrite answers "local" and
// every agent keeps its own copy.
// Reuse: the shape of jobs/health_rollback.ts runHealthRollbackJob (one bus call, ctx.touch, soft fail to retry).
// Only type imports: the test also runs from agent-runtime/src/prefix_stable.test.ts.

import type { JobRunner } from "../jobs.ts";

/** What aux-node answers for `owner.migrate` (aux-node/src/owner_profile.ts MergeResult). */
export interface MigrateProfileAnswer {
  status: "merged" | "already";
  copies?: number;
  entries?: number;
  duplicates?: number;
  chars?: number;
  limit?: number;
  over_budget?: boolean;
  agents?: string[];
  backups?: string[];
}

export const MIGRATE_PROFILE_METHOD = "owner.migrate";

export const runMigrateProfileJob: JobRunner = async (env, ctx) => {
  if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
  let r: MigrateProfileAnswer | null;
  try {
    r = await env.bus.request<MigrateProfileAnswer>(MIGRATE_PROFILE_METHOD, { job_id: ctx.job.job_id });
  } catch (e) {
    ctx.touch();
    return { status: "failed", changes: [], error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
  }
  ctx.touch();
  if (r?.status === "already") return { status: "done", changes: [] };
  if (r?.status !== "merged") return { status: "failed", changes: [], error: "aux-node gave no merge answer" };
  const agents = r.agents ?? [];
  const changes = [
    `merged ${r.copies ?? agents.length} owner profile copies${agents.length ? ` (${agents.join(", ")})` : ""} into one: ${r.entries ?? 0} entries, ${r.duplicates ?? 0} exact duplicates removed, ${(r.backups ?? []).length} backups kept as USER.md.pre-v1.1.bak`.slice(0, 300),
  ];
  if (r.over_budget) changes.push(`the owner profile is over budget (${r.chars ?? "?"}/${r.limit ?? "?"} chars), please trim; nothing was cut`);
  return { status: "done", changes };
};

/** The runner spread into jobs.ts JOB_RUNNERS (the background runtime's default job kinds). */
export const MIGRATE_PROFILE_RUNNERS = Object.freeze({ migrate_profile: runMigrateProfileJob });
