// R170 (Cheng 8 Dec 2026, Test M2: "I cannot modify the plan. It revert back to the old one."): the owner's Change on a plan is the top
// instruction of the next plan. The Change handler appends "Owner change: <words>" to the mission's text, but the planner reads the mission's
// OBJECTIVE (a separate field), so the change never reached it, and the lessons, the learned-skill hints and the repair turn's kept skills
// then brought the old step back. Here: the changes are read from the text, said first in the planning prompt, and after the plan is read
// the step a change names ("Step 2: ...") takes the owner's words and only a skill the owner named. Nothing here names an app.

import { isCleanupStep } from "./cleanup.ts";

/** The marker the Change handler writes before each change in the mission's text (aux-node missions.ts). */
export const OWNER_CHANGE_MARK = "Owner change:";

/** The owner's changes, in the order made, read from the mission text ("...\n\nOwner change: <words>" once per Change). */
export function ownerChangesOf(text: string | null | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (const part of text.split(/\n\s*\n\s*Owner change:/).slice(1)) {
    const words = part.replace(/\s+/g, " ").trim();
    if (words) out.push(words);
  }
  return out;
}

/** The step a change names and the words it says for it; undefined when it names no step. "Step 2: use X" says "X"; "use X for step 2" says all of it. */
export function stepOfChange(change: string): { step: number; words: string } | undefined {
  const lead = /^\s*(?:please\s+)?step\s*(\d{1,3})\s*[:,\-\u2013\u2014]?\s*(.*)$/is.exec(change);
  // "Step 2 and 3: ..." names more than one step: the prompt carries it
  if (lead && /^(?:and|&|to|through|-)\s*(?:step\s*)?\d/i.test(lead[2]!.trim())) return undefined;
  if (lead && lead[2]!.trim()) {
    const words = lead[2]!.trim();
    const bare = words.replace(/^(?:please\s+)?use\s+/i, "").trim();
    return { step: Number(lead[1]), words: bare.length >= 3 ? bare : words };
  }
  // "type enter after step 3" adds a step: where it goes is the planner's work, not a rewording of step 3
  if (/\b(?:after|before|between)\s+step\s*\d/i.test(change)) return undefined;
  const any = /\bstep\s*(\d{1,3})\b/i.exec(change);
  if (!any) return undefined;
  const words = change.replace(/\b(?:for|in|at|on|of)\s+step\s*\d{1,3}\b/i, " ").replace(/\bstep\s*\d{1,3}\b/i, " ").replace(/\s+/g, " ").replace(/^[\s,:;.\-]+|[\s,:;.\-]+$/g, "");
  return { step: Number(any[1]), words: words.length >= 3 ? words : change.trim() };
}

const norm = (t: string): string => t.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** True when the owner's words name this skill: its name is in them, or they are a short phrase that is part of its name ("use zoom"). */
export function namedByOwner(words: string, skill: string): boolean {
  const name = norm(skill.replace(/^command:/i, ""));
  const said = norm(words);
  if (!name || !said) return false;
  if (said.includes(name)) return true;
  const short = norm(words.replace(/\b(?:use|the|skill|command|for|step\s*\d+)\b/gi, " "));
  return short.length >= 4 && short.split(" ").length <= 3 && name.includes(short);
}

interface StepLike {
  step_no: number;
  instruction: string;
  goal?: string;
  done_when?: string;
  way_hint?: unknown;
}

/** Where the plan prompt says the owner's changes (before everything else the planner reads). */
export function ownerChangeLines(changes: readonly string[] | undefined): string[] {
  if (!changes || changes.length === 0) return [];
  return [
    "The owner changed the plan; these override everything else (the objective, the apps' skills, your lessons and any earlier plan):",
    ...changes.map((c, i) => `  ${i + 1}. ${c}`),
    "  - A change that names a step (\"Step N: ...\") is that step's words: step N says what the owner said, in their own words, and gets no way_hint unless the owner named that skill.",
    "  - A change with no step number applies to the objective and to every step it concerns: change those steps to do what the owner asked.",
    "  - Never put back a step, a skill or a way the owner changed away from, even if a lesson or an earlier plan used it.",
  ];
}

/**
 * After the plan is read: each change that names a step number makes sure that step reflects it. A step that already says the owner's words
 * keeps its wording; any other takes the owner's words (its goal and done_when, which described the old action, are dropped). The step keeps
 * a skill or command hint only when the owner's words name it, whatever put it there (the planner, a lesson, a rerun, the repair turn's
 * kept skills). A change with no step number is the prompt's work, never guessed here. A number past the plan's last step is left to the prompt.
 */
export function applyOwnerChanges<T extends StepLike>(steps: T[], changes: readonly string[] | undefined): T[] {
  if (!changes || changes.length === 0) return steps;
  const latest = new Map<number, string>();
  for (const c of changes) {
    const s = stepOfChange(c);
    if (s) latest.set(s.step, s.words);
  }
  if (latest.size === 0) return steps;
  return steps.map((step, i) => {
    const words = latest.get(step.step_no || i + 1);
    if (words === undefined || isCleanupStep(step.instruction)) return step;
    const out: T = { ...step };
    if (!norm(step.instruction).includes(norm(words))) {
      out.instruction = words;
      // the old goal and done_when described the old action: they say the owner's words now
      out.goal = words;
      out.done_when = words;
    }
    const h = step.way_hint;
    const skill = h && typeof h === "object" && typeof (h as { skill?: unknown }).skill === "string" ? (h as { skill: string }).skill : "";
    if (skill && !namedByOwner(words, skill)) delete out.way_hint;
    else if (!skill && h !== undefined && h !== "agent" && h !== "direct") delete out.way_hint;
    return out;
  });
}
