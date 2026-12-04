// T107 step 2: progress and result text for mission tasks (specs/009-missions/spec.md scenario 3, decision 3:
// minion progress is the existing task.progress, the end is task.result with a result_ref blob).

import type { AgentStep } from "./types.ts";

export const PROGRESS_MAX = 200;

/** One plain-words progress line for an agent step, at most 200 characters. */
export function progressLine(step: AgentStep, n: number): string {
  const tools = step.tools && step.tools.length > 0 ? ` (${step.tools.join(", ")})` : "";
  const text = `step ${n}: ${step.summary.replace(/\s+/g, " ").trim()}${tools}`;
  return clip(text);
}

export function clip(text: string, max = PROGRESS_MAX): string {
  return text.length <= max ? text : text.slice(0, max - 1) + "…";
}

export interface ResultSummary {
  mission_id: string;
  task_id: string;
  app_id: string;
  pane_id: string;
  steps: number;
  summary: string;
  /** R68: the panes a clean-up step closed. */
  closed?: string[];
  /** R112d: what each planned once step ended with (way used, confirmed or not, short page evidence), for the report. */
  step_results?: unknown[];
}

/** The summary JSON stored as the task.result blob. */
export function resultJson(s: ResultSummary): string {
  return JSON.stringify(s);
}
