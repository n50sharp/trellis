// D97 (Kheira v1.0.4): when a run of a learned skill returns needs_agent and the agent then reaches the goal another way, the steps the
// agent took become the skill's new steps (version + 1, the old steps kept in the skill's folder). This file holds the pure parts:
// did the agent reach the goal (read from the page's names and on/off states, never a picture), what the new steps are, and the words.
// The state of a hand-over (arm, record, repair) lives in service.ts (LearnService.replay / repairAct); the wiring that hands the agent's
// pane actions over is aux-node/src/wire_learn.ts (hookRepair).

import { goalStepIndex, switchPlan } from "./goal.ts";
import { showsEnd } from "./replay.ts";
import type { LearnedSkillData, LearnStep, PaneView } from "./types.ts";

/** How long after a hand-over the agent's acts may still repair the skill (ms). */
export const REPAIR_WINDOW_MS = 10 * 60_000;
/** The most pane acts one hand-over is followed for: a longer turn is a wander, not a repair. */
export const REPAIR_MAX_ACTS = 40;

/** Words that say nothing about WHICH switch it is. */
const FILLER = new Set(["the", "and", "for", "turn", "show", "hide", "set", "switch", "toggle", "enable", "disable", "with", "all", "off", "on"]);

function stem(w: string): string {
  return w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w;
}

function wordsOf(s: string): string[] {
  return s
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2 && !FILLER.has(w))
    .map(stem);
}

/** Is the switch the agent found the same thing the skill is about? More than half of its words are in the skill's switch name or spoken name. */
export function sameSubject(found: string, data: LearnedSkillData, oldSwitch: string): boolean {
  const mine = wordsOf(found);
  if (mine.length === 0) return false;
  const known = new Set([...wordsOf(oldSwitch), ...wordsOf(data.name), ...wordsOf(data.goal?.text ?? "")]);
  return mine.filter((w) => known.has(w)).length * 2 > mine.length;
}

/**
 * Has the agent reached the skill's goal? Yes when the page shows the skill's end state as the skill knew it, or when the last thing
 * the agent did was flip a switch to the same on/off state, the page shows it so now, and it is the same subject (its name shares the
 * skill's words: the page may have renamed it). A skill with no end state cannot be confirmed, so it is never repaired.
 */
export function confirmsGoal(data: LearnedSkillData, agentSteps: LearnStep[], view: PaneView): boolean {
  const gi = goalStepIndex(data.steps);
  if (gi < 0) return false;
  const old = data.steps[gi] as Extract<LearnStep, { kind: "click" | "select" }>;
  const oldPlan = switchPlan(old.target)!;
  if (showsEnd(oldPlan, old.target, view)) return true;
  const last = agentSteps[agentSteps.length - 1];
  if (!last || (last.kind !== "click" && last.kind !== "select")) return false;
  const plan = switchPlan(last.target);
  if (!plan || plan.endWord !== oldPlan.endWord) return false;
  return showsEnd(plan, last.target, view) && sameSubject(last.target.name, data, old.target.name);
}

/** The new steps: what the run already did before it stopped (the page is in that state), then what the agent did. */
export function repairedSteps(old: LearnStep[], failedIndex: number, agent: LearnStep[]): LearnStep[] {
  return [...old.slice(0, Math.max(0, Math.min(failedIndex, old.length))), ...agent];
}

/** The file that keeps the steps a repair replaced, in the skill's folder. */
export function keptStepsPath(version: number): string {
  return `references/steps-v${version}.json`;
}

/** What is kept of the replaced version. */
export function keptStepsText(data: LearnedSkillData): string {
  const { steps, goal, direct, start_url, test } = data;
  return JSON.stringify({ version: data.steps_version ?? 1, start_url, steps, ...(goal ? { goal } : {}), ...(direct ? { direct } : {}), ...(test ? { test } : {}) }, null, 1);
}

/** The line the owner reads. */
export function repairedWords(title: string): string {
  return `I updated the skill ${title}: the page had changed.`;
}
