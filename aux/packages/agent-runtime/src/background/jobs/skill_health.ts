// v1.1.0 C15 (Kheira M13d): the `skill_health` background job (and the daily `health_sweep`, the same pass over every skill
// that waits for a review). docs/78-v110-design.md 5.3 (rules first; else exactly one curation-lane call with JSON
// {cause <= 200, action, why}, validated; anything else = "needs attention, cause unclear"; at most 5 reviews per idle pass),
// 6.1-6.3 (background only, stop at once) and 6.9 'C15'. Owner's words (CHANGELOG R186): "monitor and review why certain skill
// work but failed to work later".
//
// The job asks aux-node for the review facts of the skills whose first bad run has no review yet (bus skill.health_facts:
// the C12 projection's skill_health row, whatChanged(G, B), the failure groups, steps and machines), decides with
// skills/src/health_review.ts reviewSkillHealth, and hands each result to aux-node as one skill_health_review event (bus
// skill.health_review; the projection copies it into skill_health.cause / action). V8: the review input also gets up to 5
// notes or items that name the skill (memory.manage list of every agent, read once per pass). The review never changes a
// skill itself; the owner acts in chat (skill_health tool) and the line says the words to use.
// Stop at once: bg.stop aborts ctx.signal (a turn started: the owner is active); no review or model call starts after it.
// R189: no token or money cap; the one call is a `usage` event with lane curation and the job id (runtime.ts).
// Reuse: Kheira review.ts (curation lane via lane.ts makeLaneChat, assistantText), jobs.ts runReviewJob (usage per lane),
// Hermes agent/curator.py (rules first, a plain run report).
// Needs from aux-node (not owned here; see .sf/result.json): bus `skill.health_facts {skill?, limit}` -> {facts:
// SkillReviewFacts[]} and `skill.health_review {skill, first_bad_run, cause, action, why, by}` -> {event_id} (both background
// only). Without them the job is skipped with a plain line.
import type { Message } from "@earendil-works/pi-ai";
import {
  MAX_REVIEWS_PER_PASS,
  notesNaming,
  reviewSkillHealth,
  skillAliases,
  type HealthReviewAsk,
  type MemoryEntry,
  type SkillReviewFacts,
} from "../../../../skills/src/health_review.ts";
import { makeLaneChat } from "../../lane.ts";
import { assistantText } from "../../review.ts";
import type { JobCtx, JobEnv, JobResult, JobRunner } from "../jobs.ts";
import { agentsFor, isMissingMethod, memoryOf } from "./failure_notes.ts";

export const SKILL_HEALTH_FACTS_METHOD = "skill.health_facts";
export const SKILL_HEALTH_REVIEW_METHOD = "skill.health_review";

/** What the owner says in chat to act on a suggestion (the C9 skill_health tool; the page is read-only). */
const SAY: Record<string, string> = {
  rollback: "roll back skill",
  repair: "repair skill",
  relearn: "re-learn skill",
  retire: "retire skill",
  wait: "skill health status of",
  needs_attention: "skill health status of",
};

/** The curation-lane call (design 5.3: the cheapest model; usage lands with lane curation and the job id). */
export function laneAsk(env: JobEnv, ctx: JobCtx): HealthReviewAsk {
  const chat = makeLaneChat({ lane: "curation", config: env.profile.lanes.curation, catalog: env.catalog, coreEndpoint: env.coreEndpoint, onUsage: (u) => ctx.usage(u) });
  return async ({ system, prompt, signal }) => {
    const messages: Message[] = [{ role: "user", content: [{ type: "text", text: prompt }], timestamp: Date.now() } as Message];
    const { message } = await chat({ system, messages, tools: [], signal });
    return assistantText(message);
  };
}

function validFacts(v: unknown): v is SkillReviewFacts {
  const f = v as Partial<SkillReviewFacts> | null;
  return !!f && typeof f.skill === "string" && f.skill !== "" && typeof f.first_bad_run === "string" && f.first_bad_run !== "" && typeof f.state === "string";
}

export interface SkillHealthJobOptions {
  /** The model call (tests: a stub). Default: one curation-lane call (laneAsk). */
  ask?: (env: JobEnv, ctx: JobCtx) => HealthReviewAsk;
  /** Counts the model calls of a pass (tests, MEMEVAL m13_review_model_calls). */
  onModelCalls?: (n: number) => void;
}

/** One review pass: at most MAX_REVIEWS_PER_PASS skills; a job ref "skill:<name>" reviews that skill only. */
export function makeSkillHealthJob(o: SkillHealthJobOptions = {}): JobRunner {
  return async (env, ctx): Promise<JobResult> => {
    if (ctx.signal.aborted) return { status: "failed", changes: [], error: "stopped" };
    const one = /^skill:([A-Za-z0-9][A-Za-z0-9._-]{0,127})$/.exec(ctx.job.ref.trim())?.[1];
    let facts: SkillReviewFacts[];
    try {
      const r = await env.bus.request<{ facts?: unknown[] }>(SKILL_HEALTH_FACTS_METHOD, { ...(one ? { skill: one } : {}), limit: MAX_REVIEWS_PER_PASS });
      ctx.touch();
      facts = (Array.isArray(r?.facts) ? r.facts : []).filter(validFacts);
    } catch (e) {
      if (isMissingMethod(e)) return { status: "skipped", changes: [], error: "aux-node on this machine does not hand out skill health facts yet (skill.health_facts): nothing reviewed" };
      throw e;
    }
    const todo = facts.slice(0, MAX_REVIEWS_PER_PASS);
    if (todo.length === 0) return { status: "done", changes: [] };
    // V8: the notes and items that name each skill, read once per pass (a failed read only leaves them out)
    const entries: MemoryEntry[] = [];
    try {
      for (const agent of (await agentsFor(env, ctx)) ?? []) entries.push(...(await memoryOf(env, ctx, agent)).entries);
    } catch {
      /* the review goes on without notes */
    }
    let ask: HealthReviewAsk | undefined;
    const lazyAsk: HealthReviewAsk = (req) => (ask ??= (o.ask ?? laneAsk)(env, ctx))(req);
    const changes: string[] = [];
    let calls = 0;
    try {
      for (const f of todo) {
        // stop at once: the owner started a turn (bg.stop); the rest wait for the next idle pass
        if (ctx.signal.aborted) return { status: "failed", changes, error: "stopped" };
        const notes = notesNaming(entries, { name: f.skill, aliases: f.aliases?.length ? [f.skill, ...f.aliases] : skillAliases(f.skill) });
        const d = await reviewSkillHealth(f, { ask: lazyAsk, nowMs: (env.now ?? (() => new Date()))().getTime(), signal: ctx.signal, notes });
        calls += d.model_calls;
        if (ctx.signal.aborted) return { status: "failed", changes, error: "stopped" };
        await env.bus.request(SKILL_HEALTH_REVIEW_METHOD, { skill: f.skill, first_bad_run: f.first_bad_run, cause: d.cause, action: d.action, why: d.why, by: d.by });
        ctx.touch();
        changes.push(`reviewed skill ${f.skill}: ${d.cause} Suggested: ${d.action.replace("_", " ")} (say "${SAY[d.action]} ${f.skill}")`.slice(0, 200));
      }
    } catch (e) {
      if (isMissingMethod(e)) return { status: "skipped", changes, error: "aux-node on this machine does not take skill health reviews yet (skill.health_review)" };
      throw e;
    } finally {
      o.onModelCalls?.(calls);
    }
    return { status: "done", changes };
  };
}

export const runSkillHealthJob: JobRunner = makeSkillHealthJob();

/**
 * The runners to add to the background runtime's job kinds (jobs.ts JOB_RUNNERS): skill_health (one skill or a pass) and the
 * daily health_sweep (the scheduler's idle pass, design 6.2: the same review over every skill that waits for one).
 */
export const SKILL_HEALTH_RUNNERS = Object.freeze({ skill_health: runSkillHealthJob, health_sweep: runSkillHealthJob });
