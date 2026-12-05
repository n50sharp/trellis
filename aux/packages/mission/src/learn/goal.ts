// D94: the goal a learned skill keeps, in plain words, plus the end state to confirm (worked out from the last switch step).
// A switch is a clicked element whose label ends in ON/OFF ("Live Flights: OFF" -> "Live Flights: ON"), or one the page showed
// with an on/off state (aria-checked / aria-pressed). Everything here reads names and states, never a picture.

import type { LearnGoal, LearnStep, LearnTarget } from "./types.ts";

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();

/** D94: what the owner's click on a switch changes: the label it had and the label it ends with (null when the name has no ON/OFF). */
export function switchLabels(name: string): { start: "on" | "off"; end: string } | null {
  const m = /^(.*?)([\s:\-\u2013\u2014]+)(on|off)$/i.exec(name.trim());
  if (!m || m[1]!.trim() === "") return null;
  const word = m[3]!;
  // a plain word that merely ends in "on"/"off" ("Session", "Icon") has no separator and is not a switch; and a bare
  // lower-case "Turn on" with only a space is an ordinary button, so a space alone counts only for ON/OFF written in capitals
  if (!/[:\-\u2013\u2014]/.test(m[2]!) && word !== word.toUpperCase()) return null;
  const to = word.toLowerCase() === "on" ? "off" : "on";
  const cased = word === word.toUpperCase() ? to.toUpperCase() : word[0] === word[0]!.toUpperCase() ? to[0]!.toUpperCase() + to.slice(1) : to;
  return { start: word.toLowerCase() as "on" | "off", end: `${m[1]}${m[2]}${cased}` };
}

/** D108: the name of a switch whose state is part of its name, without the state ("Live Flights: OFF" -> "Live Flights"); null when the name carries no ON/OFF. */
export function switchBase(name: string): string | null {
  const m = /^(.*?)[\s:\-\u2013\u2014]+(on|off)$/i.exec(name.trim());
  return m && switchLabels(name) ? m[1]!.trim() : null;
}

export interface SwitchPlan {
  /** the label of the end state ("Live Flights: ON"), or "" when the switch only has an on/off state */
  endLabel: string;
  /** "on" or "off": the state the click ends in */
  endWord: "on" | "off";
  startLabel: string;
}

/** D94: is this step's target a switch? By its label (X: OFF) or by the on/off state the recording kept. */
export function switchPlan(t: LearnTarget): SwitchPlan | null {
  const l = switchLabels(t.name);
  if (l) return { endLabel: l.end, endWord: l.start === "on" ? "off" : "on", startLabel: t.name.trim() };
  if (t.on !== undefined && norm(t.name) !== "") return { endLabel: "", endWord: t.on ? "off" : "on", startLabel: t.name.trim() };
  return null;
}


/** D95: the index of the LAST switch step (the step whose end state is the goal), or -1. */
export function goalStepIndex(steps: LearnStep[]): number {
  for (let i = steps.length - 1; i >= 0; i--) {
    const s = steps[i]!;
    if ((s.kind === "click" || s.kind === "select") && switchPlan(s.target)) return i;
  }
  return -1;
}

/** The goal of a skill: its spoken name, and the end state of the LAST switch step when there is one. */
export function deriveGoal(name: string, steps: LearnStep[]): LearnGoal {
  const text = name.replace(/\s+/g, " ").trim();
  const i = goalStepIndex(steps);
  if (i < 0) return { text };
  const s = steps[i] as Extract<LearnStep, { kind: "click" | "select" }>;
  const plan = switchPlan(s.target)!;
  return { text, end: { name: s.target.name.trim(), label: plan.endLabel || `${s.target.name.trim()} (${plan.endWord})`, state: plan.endWord } };
}

/** The end state in words, for a message. */
export function endWords(goal: LearnGoal | undefined): string {
  return goal?.end ? goal.end.label : "";
}

export type { LearnTarget };
