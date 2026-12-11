// v1.1.2 M12 fleet sharing (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5; CHANGELOG R185 plan M12).
// The daily `share` job (memory/src/projection.ts DAILY_KINDS, handed out last: BG_KIND_LAST) runs the privacy check
// (memory/src/propose.ts shareCheck) on what this machine may give to the fleet:
// - lessons: bg.next hands the job job.input = {lessons, private} (aux-node background.ts, from projection.ts shareInput: the
//   lessons not yet shared or checked at their revision, and the terms of the node-scope owner facts). The job counts which
//   pass. The fleet write itself is aux-node's (the background agent has no fleet link): when this job reports done,
//   aux-node background.ts runs the same shareCheck again right before each memory.propose (propose.ts proposeFleetMemory
//   with item_id, from_node, revision), and a lesson that fails stays node scope (memory_share_checked).
// - kept workflow skills (usage created_by workflow, state active; a candidate never travels): a skill that passes gets
//   `fleet_share: <hash>` under metadata (skill_manage patch, only when the skill is not in use); one that fails loses it. The
//   R134 share (mission plan/skills_sync.ts createSkillShare scan) sends only a kept workflow skill whose mark equals the hash
//   of its text, with its source machine (made_on) and version (content_sha): no second path.
// bg.stop stops at once: nothing is written after the stop.
// Sources: Kheira background/jobs/workflow.ts (job shape, job.input from bg.next, clearCandidateFlag's patch of SKILL.md,
// skill.in_use before a write), jobs.ts runMigrateSkillFormatJob (a skill in use waits for the next day).
import fsp from "node:fs/promises";
import path from "node:path";
import { SKILL_FILE } from "@trellis/skills";
import { SHARE_JOB, shareCheck, shareHash, shareMarkOf, withShareMark, withoutShareMark } from "../../../../memory/src/propose.ts";
import type { JobCtx, JobEnv, JobResult, JobRunner } from "../jobs.ts";

/** One lesson as bg.next hands it out (memory/src/projection.ts ShareLesson). */
export interface ShareJobLesson {
  item_id: string;
  text: string;
  sensitivity: string;
  revision: number;
}

export interface ShareCount {
  lessons: number;
  lessons_ok: number;
  lessons_kept: number;
  skills: number;
  skills_offered: number;
  skills_kept: number;
  skills_waiting: number;
  stopped: boolean;
}

export interface ShareJobOptions {
  /** What the job did (tests). */
  onCount?: (c: ShareCount, job: JobCtx["job"]) => void;
}

/** The job input bg.next handed out, checked. */
function inputOf(ctx: JobCtx): { lessons: ShareJobLesson[]; private: string[] } {
  const raw = (ctx.job.input ?? {}) as { lessons?: unknown; private?: unknown };
  const lessons = (Array.isArray(raw.lessons) ? raw.lessons : []).filter(
    (l): l is ShareJobLesson => !!l && typeof l === "object" && typeof (l as ShareJobLesson).item_id === "string" && typeof (l as ShareJobLesson).text === "string",
  );
  const priv = (Array.isArray(raw.private) ? raw.private : []).filter((t): t is string => typeof t === "string" && t.length > 0);
  return { lessons, private: priv };
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

export async function runShare(env: JobEnv, ctx: JobCtx, o: ShareJobOptions = {}): Promise<JobResult> {
  const input = inputOf(ctx);
  const count: ShareCount = { lessons: input.lessons.length, lessons_ok: 0, lessons_kept: 0, skills: 0, skills_offered: 0, skills_kept: 0, skills_waiting: 0, stopped: false };
  const changes: string[] = [];
  const terms = { privateTerms: input.private };
  try {
    for (const l of input.lessons) {
      if (ctx.signal.aborted) break;
      const v = shareCheck({ kind: "lesson", text: l.text, sensitivity: l.sensitivity }, terms);
      if (v.ok) count.lessons_ok++;
      else count.lessons_kept++;
    }
    if (count.lessons_ok) changes.push(`${plural(count.lessons_ok, "lesson passed", "lessons passed")} the privacy check for the other machines`);
    if (count.lessons_kept) changes.push(`${plural(count.lessons_kept, "lesson stays", "lessons stay")} on this machine (private)`);

    const usage = await env.skills.usage();
    for (const s of await env.skills.list()) {
      if (ctx.signal.aborted) break;
      const u = usage[s.name];
      if (!u || u.created_by !== "workflow" || u.state !== "active") continue; // only kept workflow skills
      count.skills++;
      let md: string;
      try {
        md = await fsp.readFile(path.join(s.path, SKILL_FILE), "utf8");
      } catch {
        continue;
      }
      const v = shareCheck({ kind: "skill", text: withoutShareMark(md) }, terms);
      const want = v.ok ? shareHash(md) : null;
      if (shareMarkOf(md) === want) continue; // already as it should be
      const next = withShareMark(md, want);
      if (next === null || next === md) continue;
      const inUse = await env.bus.request<{ in_use?: boolean }>("skill.in_use", { skill: s.name }).catch(() => ({ in_use: true }));
      ctx.touch();
      if (inUse?.in_use) {
        count.skills_waiting++;
        continue; // tried again tomorrow
      }
      if (ctx.signal.aborted) break;
      await env.skills.manage({ action: "patch", name: s.name, old_string: md, new_string: next });
      ctx.touch();
      if (v.ok) {
        count.skills_offered++;
        changes.push(`workflow skill ${s.name} offered to the other machines`.slice(0, 200));
      } else {
        count.skills_kept++;
        changes.push(`workflow skill ${s.name} stays on this machine: ${v.reason}`.slice(0, 200));
      }
    }
  } finally {
    count.stopped = ctx.signal.aborted;
    o.onCount?.(count, ctx.job);
  }
  return { status: "done", changes };
}

export const runShareJob: JobRunner = (env, ctx) => runShare(env, ctx);

export const SHARE_RUNNERS: Readonly<Record<string, JobRunner>> = Object.freeze({ [SHARE_JOB]: runShareJob });
