// R87 (v0.11.2): one plain line when a mission task stops on a cap or an error:
// "Ran out of time on step 2 of 5 (<step text>) after 10 minutes". Pure; the runner (run.ts) puts it in task.blocked detail.

export interface CapInput {
  /** The block reason: wall_cap, turn_cap, tool_cap, token_cap, agent_crash or error. */
  reason: string;
  /** The step the agent was on (1-based) and how many steps the task has. */
  step: number;
  steps: number;
  /** The owner's words for that step (cut at 80 characters). */
  stepText?: string;
  /** How long the task ran (wall_cap only). */
  minutes?: number;
  /** A short reason for an error. */
  detail?: string;
}

/** The block reasons that get a plain line. */
export const CAP_REASONS: readonly string[] = ["wall_cap", "turn_cap", "tool_cap", "token_cap", "agent_crash", "error"];

const STEP_TEXT_MAX = 80;
const ERROR_MAX = 120;

function cut(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1) + "…";
}

/** One plain line for a task that stopped on a cap or an error; undefined for any other reason. */
export function capText(i: CapInput): string | undefined {
  if (!CAP_REASONS.includes(i.reason)) return undefined;
  const steps = Math.max(1, Math.floor(i.steps) || 1);
  const step = Math.min(steps, Math.max(1, Math.floor(i.step) || 1));
  const at = `step ${step} of ${steps}`;
  const text = i.stepText ? cut(i.stepText, STEP_TEXT_MAX) : "";
  const what = text ? ` (${text})` : "";
  switch (i.reason) {
    case "wall_cap": {
      const m = i.minutes !== undefined && Number.isFinite(i.minutes) && i.minutes > 0 ? Math.max(1, Math.round(i.minutes)) : 0;
      return `Ran out of time on ${at}${what}${m ? ` after ${m} minute${m === 1 ? "" : "s"}` : ""}`;
    }
    case "turn_cap":
      return `Used all its model calls on ${at}${what}`;
    case "tool_cap":
      return `Used all its tool calls on ${at}${what}`;
    case "token_cap":
      return `Hit its token limit on ${at}${what}`;
    default: {
      const why = i.detail ? cut(i.detail.split("\n")[0] ?? "", ERROR_MAX) : "";
      return `Stopped with an error on ${at}${why ? `: ${why}` : ""}`;
    }
  }
}

/** The plain line a task.blocked carries in `detail` for a cap or an error reason; undefined for any other block (a capability gap's detail is its need) or no detail. */
export function capDetail(reason: unknown, detail: unknown): string | undefined {
  return typeof reason === "string" && CAP_REASONS.includes(reason) && typeof detail === "string" && detail.trim() !== "" ? detail.trim() : undefined;
}

/** The N of a progress note that starts with "Step N:" (any case, ':' '.' or '-' after it); undefined otherwise. */
export function stepFromSummary(summary: string): number | undefined {
  const m = /^\s*step\s+(\d{1,3})\s*[:.\-–]/i.exec(summary);
  return m ? Number(m[1]) : undefined;
}
