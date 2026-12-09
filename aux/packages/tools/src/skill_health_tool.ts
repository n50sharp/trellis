// v1.1.0 C9 (docs/78-v110-design.md 6.5 "Agent tools", 5.5 and 6.9 'C14'/'C16'): skill_health, the chat agent's way to act on
// a skill's health when the owner asks ("why does x fail", "try x again", "roll x back", "retire x"). Toolset `memory`.
// One bus request (skill.health) to this node's aux-node (aux-node/src/memory.ts skillHealth):
//   status      the run record (C12 skill_health row): state, runs that worked, hold, cause
//   try_again   one skill_hold_lifted event, in the turn (C14: the same-failure hold is lifted once)
//   rollback / repair / relearn / retire
//               queued as one owner_change job for the background agent, done when the skill is not in use
// Reuse: none from Hermes or pi fits as code (Hermes tools/skill_usage.py and skill_provenance.py keep usage and provenance but
// have no owner-facing hold or rollback action); the action words are the C14/C16 owner words.

import { obj, oneOf, str } from "@earendil-works/pi-schema";
import { busError, busOf } from "./memory_manage.ts";
import { ToolError, type ToolSpec } from "./registry.ts";

export const SKILL_HEALTH_ACTIONS = ["status", "try_again", "rollback", "repair", "relearn", "retire"] as const;
export type SkillHealthAction = (typeof SKILL_HEALTH_ACTIONS)[number];

export interface SkillHealthArgs {
  action: SkillHealthAction;
  skill: string;
}

export const skillHealth: ToolSpec<SkillHealthArgs> = {
  name: "skill_health",
  description:
    "See and act on a skill's health when the owner asks. status: how its runs went and whether it is on hold. try_again: lift the hold " +
    "so it is tried once more. rollback, repair, relearn and retire wait until the skill is not in use and show up under Changes made in " +
    "the background; tell the owner what the answer says. skill is the name as listed (skill:<name> also works).",
  schema: obj({
    action: oneOf(SKILL_HEALTH_ACTIONS, { description: "status, try_again, rollback, repair, relearn or retire" }),
    skill: str({ description: "The skill's name, exactly as listed" }),
  }),
  toolset: "memory",
  // offered like `cleanup` (R111): without the node's bus (ToolCore.busRequest) a call answers E_UNAVAILABLE in plain words
  available: () => true,
  timeoutMs: 20_000,
  maxResultBytes: 16_000,
  parallelSafe: false,
  replay: "unsafe",
  async run(a, ctx) {
    const skill = a.skill.trim();
    if (!/^(skill:)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(skill)) throw new ToolError("E_BAD_REQUEST", "skill must be a skill name as listed");
    const bus = busOf(ctx, "skill_health");
    let r: { text?: string } & Record<string, unknown>;
    try {
      r = ((await bus("skill.health", { action: a.action, skill, session_id: ctx.sessionId })) ?? {}) as typeof r;
    } catch (e) {
      throw busError(e, "skill.health");
    }
    return { text: typeof r.text === "string" && r.text ? r.text : "done", details: r };
  },
};

export const skillHealthTools: ToolSpec[] = [skillHealth];
