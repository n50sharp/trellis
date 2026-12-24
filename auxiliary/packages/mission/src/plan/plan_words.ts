// A mission's plan
// in the owner's words, every step in full: its number and words, the machine (by name) and app, the skill or app command it uses with
// every input (or plainly that no skill is used, and why), what "done" means, and for a watch how often and how long. No JSON, no ids.
// Used by the plan approval card in Agent Chat (assist/approvals.ts) and the mission chat line once the plan starts (plan/fanout.ts).
// Cards plans (docs/v1.3.0/mission-cards-design.md 8.4; item MC6) render one line per card in run order plus its Done when gates.
// Nothing here names an app.
//
// What the owner reads
// by default is SHORT: one plain line per step ("Step 2: Zoom to Singapore Changi Airport (skill: Show in gods eye view)"), the skill
// named in brackets only when a learned skill will be used. The blocks (machine, skill/command inputs, goal, done when, timing) are
// still built here (planStepLines / formatPlanDetail({ full: true }) / planStepDetail), but nothing owner-facing asks for them by default.

import { isCleanupStep } from "./cleanup.ts";
import type { MissionCard } from "../card/types.ts";
import { chatOnlyStep } from "../runner/steps.ts";

export interface PlanWordsStep {
  step_no: number;
  instruction: string;
  assignee: string;
  app_id?: string | null;
  app_origin?: string | null;
  app?: { name?: string | null; origin?: string | null; app_id?: string | null } | string | null;
  goal?: string;
  done_when?: string;
  kind?: "once" | "watch";
  every_s?: number;
  for_min?: number;
  way_hint?: "direct" | "agent" | { skill: string; inputs?: Record<string, string> } | string | null;
  card?: MissionCard;
  after?: number[];
}

const COMMAND = "command:";

/** A machine's name as the owner says it: the trellis-m- / trellis-overlord- prefix of its registry name left out. */
export function shortMachineName(name: string): string {
  const short = name.replace(/^trellis-(?:m|overlord)-/i, "");
  return short.length >= 3 ? short : name;
}

/** The machine a step runs on, by name when known ("effibit01"), else its id; a capability step says what kind of machine. */
export function machineWords(assignee: string, names?: Record<string, string>): string {
  if (assignee.startsWith("minion:")) {
    const id = assignee.slice("minion:".length);
    return names?.[id] ? shortMachineName(names[id]) : id;
  }
  if (assignee.startsWith("capability:")) return `any ${assignee.slice("capability:".length)} machine`;
  return assignee;
}

export function appWords(s: PlanWordsStep): string {
  if (s.app && typeof s.app === "object" && s.app.name) return s.app.name;
  if (typeof s.app === "string" && s.app) return s.app;
  return s.app_origin || s.app_id || "";
}

function cardAppWords(s: PlanWordsStep): string {
  const apps = s.card?.apps;
  if (apps && apps.length > 0) {
    if (apps.length === 1 && !apps[0]!.name && s.app && typeof s.app === "object" && s.app.name) return s.app.name;
    const seen = new Set<string>();
    const names: string[] = [];
    for (const a of apps) {
      const label = a.name?.trim() || a.origin?.trim() || a.app_id?.trim() || "";
      if (label && !seen.has(label)) {
        seen.add(label);
        names.push(label);
      }
    }
    if (names.length > 0) return names.join(", ");
  }
  return appWords(s);
}

/** One card in plain words (design 8.4): "n. <machine> · <app> · <title>" (+ waits for card k), then "   Done when: <gates>". */
function planCardLines(s: PlanWordsStep, n: number, names?: Record<string, string>): string[] {
  const card = s.card!;
  const no = card.card_no || s.step_no || n;
  const machine = machineWords(s.assignee, names);
  const app = cardAppWords(s);
  const title = (card.title || s.instruction).trim();
  const after = (s.after?.length ? s.after : card.after) ?? [];
  const waits = after.length === 1 ? ` · waits for card ${after[0]}` : after.length > 1 ? ` · waits for cards ${after.join(", ")}` : "";
  const head = `${no}. ${[machine, app, title].filter(Boolean).join(" · ")}${waits}`;
  const gates = (card.gates ?? []).map((g) => g.says.trim()).filter(Boolean).join("; ");
  return gates ? [head, `   Done when: ${gates}`] : [head];
}

/** The step's way as an object, a skill written as a JSON string read too. */
function hintOf(s: PlanWordsStep): { skill: string; inputs: Record<string, string> } | "direct" | "agent" | undefined {
  let h: unknown = s.way_hint;
  if (typeof h === "string" && h.trim().startsWith("{")) {
    try {
      h = JSON.parse(h.trim());
    } catch {
      /* left as words */
    }
  }
  if (h && typeof h === "object" && typeof (h as { skill?: unknown }).skill === "string" && (h as { skill: string }).skill.trim()) {
    const raw = (h as { inputs?: unknown }).inputs;
    const inputs: Record<string, string> = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") inputs[k] = String(v);
    }
    return { skill: (h as { skill: string }).skill.trim(), inputs };
  }
  if (typeof h === "string" && /^\s*direct\s*$/i.test(h)) return "direct";
  if (typeof h === "string" && /^\s*agent\s*$/i.test(h)) return "agent";
  return undefined;
}

/** One input in plain words: "place: Changi", "area lat: 1.35", "callsign: the callsign an earlier step found", "choose by \"lowest altitude_m\"". */
function inputWords(key: string, value: string): string {
  const v = value.trim();
  if (key === "pick") return `choose by "${v}"`;
  const name = key.replace(/[._]/g, " ");
  if (v.startsWith("@")) return `${name}: the ${v.slice(1).replace(/_/g, " ")} an earlier step found`;
  return `${name}: ${v}`;
}

/** The line that says how the step is done: the skill or app command with every input, or that no skill is used and why. */
export function wayLine(s: PlanWordsStep): string {
  if (isCleanupStep(s.instruction)) return "No skill: the clean-up closes the apps this mission opened by itself.";
  const h = hintOf(s);
  if (h && typeof h === "object") {
    const command = h.skill.startsWith(COMMAND);
    const name = command ? h.skill.slice(COMMAND.length).trim() : h.skill;
    const inputs = Object.entries(h.inputs).filter(([, v]) => v.trim() !== "");
    const with_ = inputs.length ? ` with ${inputs.map(([k, v]) => inputWords(k, v)).join(", ")}` : " (it needs no inputs)";
    const each = s.kind === "watch" ? ", run again at every check" : "";
    return command
      ? `App command: "${name}" (the app answers by itself, no clicks)${with_}${each}.`
      : `Skill: "${name}"${with_}${each}.`;
  }
  const spec = { instruction: s.instruction, goal: s.goal ?? s.instruction, done_when: s.done_when ?? s.instruction, kind: s.kind ?? "once" };
  if (chatOnlyStep(spec)) return "No skill: the machine writes this in the chat itself.";
  const may = /\bmay use\s*:\s*([^.]+)/i.exec(s.instruction)?.[1]?.trim();
  if (h === "direct") return "No skill: the agent works the page itself, the app's own direct way (no learned skill is needed for it).";
  return `No skill: the agent works the page itself, because no tested skill of this app does this step yet${may ? ` (it may use ${may})` : ""}.`;
}

/** One step's detail in plain words (the parts the chat card and the mission page's plan both show). */
export interface PlanStepDetail {
  step_no: number;
  instruction: string;
  /** The short line the owner reads by default ("Step 2: Zoom to ... (skill: ...)"); the fields below are for an explicit expand. */
  line: string;
  /** The skill or app command with every input, or "No skill: ..." and why (wayLine). */
  way: string;
  done_when: string;
  /** Only when it says more than the step's words. */
  goal?: string;
  /** A watch's timing: "checks every 30 s for 10 min". */
  repeats?: string;
}

/** A step's detail, the same words planStepLines writes (also on the mission page's plan, kanban/project.ts). */
export function planStepDetail(s: PlanWordsStep, n: number): PlanStepDetail {
  const instruction = s.instruction.trim();
  const goal = s.goal?.trim();
  return {
    step_no: s.step_no || n,
    instruction,
    line: planStepLine(s, n),
    way: wayLine(s),
    done_when: (s.done_when || s.goal || s.instruction).trim(),
    ...(goal && goal !== instruction ? { goal } : {}),
    ...(s.kind === "watch" ? { repeats: `checks every ${s.every_s ?? 30} s for ${typeof s.for_min === "number" ? `${s.for_min} min` : "the time the mission says"}` } : {}),
  };
}

/** One step in full, as lines: "1. <words>", then the machine and app, the skill or app command, done when, and a watch's timing. */
export function planStepLines(s: PlanWordsStep, n: number, names?: Record<string, string>): string[] {
  const app = appWords(s);
  const d = planStepDetail(s, n);
  const lines = [`${d.step_no}. ${d.instruction}`, `   Machine: ${machineWords(s.assignee, names)}${app ? `, in ${app}` : ""}`, `   ${d.way}`];
  if (d.goal) lines.push(`   Goal: ${d.goal}`);
  lines.push(`   Done when: ${d.done_when}`);
  if (d.repeats) lines.push(`   Repeats: ${d.repeats}`);
  return lines;
}

/** The name of the learned skill or app command a step will use, "" when it uses none (the agent works the page itself). */
export function stepSkillName(s: PlanWordsStep): string {
  if (isCleanupStep(s.instruction)) return "";
  const h = hintOf(s);
  if (!h || typeof h !== "object") return "";
  return (h.skill.startsWith(COMMAND) ? h.skill.slice(COMMAND.length) : h.skill).trim();
}

/** A sentence's closing full stop(s) dropped; whitespace tidied. */
const plain = (t: string): string => t.replace(/\s+/g, " ").trim().replace(/[\s.]+$/, "");
/** The old planner marks at the end of a step's words ("No tested skill yet.", "May use: ..."): an owner never needs them. */
const OLD_MARKS = /\s*\bno tested skill yet\b\.?|\s*\bmay use\s*:[^.]*\.?/gi;
const HAS_TIME = /\b(?:min(?:ute)?s?|hours?|hrs?|seconds?|secs?)\b/i;

/**
 * One step as the owner says it: "Step 2: Zoom to Singapore Changi Airport (skill: Show in gods eye view)". The skill (or app
 * command) is named only when one will be used; a watch says how long when its words do not.
 */
export function planStepLine(s: PlanWordsStep, n: number): string {
  let words = plain(s.instruction.replace(OLD_MARKS, " "));
  if (words === "") words = plain(s.instruction);
  if (s.kind === "watch" && typeof s.for_min === "number" && !HAS_TIME.test(words)) words += ` for ${s.for_min} min`;
  const skill = stepSkillName(s);
  return `Step ${s.step_no || n}: ${words}${skill ? ` (skill: ${skill})` : ""}`;
}

/**
 * The whole plan as the owner reads it: a head line (with the "use a skill if available" policy), then one short line per step.
 * `full: true` is the form (every step in full, a blank line between steps); nothing asks for it by default.
 */
export function formatPlanDetail(
  p: { title?: string; mission_id: string; steps: PlanWordsStep[]; machines?: Record<string, string> },
  opts: { full?: boolean } = {},
): string {
  const name = p.title ? p.title.trim().slice(0, 80) : p.mission_id;
  const sorted = [...p.steps].sort((a, b) => a.step_no - b.step_no);
  if (sorted.length > 0 && sorted.every((s) => !!s.card)) {
    const count = `${sorted.length} card${sorted.length === 1 ? "" : "s"}`;
    const cards = sorted.flatMap((s, i) => planCardLines(s, i + 1, p.machines));
    return [`Plan for ${name} (${count}, in this order):`, ...cards].join("\n");
  }
  const count = `${p.steps.length} step${p.steps.length === 1 ? "" : "s"}`;
  if (opts.full) {
    const steps = sorted.map((s, i) => planStepLines(s, i + 1, p.machines).join("\n"));
    return [`Plan for ${name} (${count}):`, ...steps].join("\n\n");
  }
  return [`Plan for ${name} (${count}; agents use a learned skill when one fits):`, ...sorted.map((s, i) => planStepLine(s, i + 1))].join("\n");
}

/** "08:15": the hour and minute of a time on this machine's clock; "" for no time. */
export function clockWords(at: string | Date | undefined): string {
  const d = at instanceof Date ? at : at ? new Date(at) : undefined;
  if (!d || Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}
