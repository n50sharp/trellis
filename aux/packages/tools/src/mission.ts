// Agent tool for mission task turns: mission_finding (specs/009-missions design decision 3, E36-S03; docs/spec/05-design.md
// section 2.2 ledger.append). The tool name uses `_` (registry rule [a-z0-9_]). It appends one mission_finding event whose
// mission_id and task_id come from the running task (ToolContext.mission, set by the node for the turn), never from the model.
// Offered only while a mission task turn runs.

import { obj, str, opt } from "@earendil-works/pi-schema";
import { ToolError, type ToolSpec } from "./registry.ts";

export const MISSION_TOOLSET = "mission";

interface FindingArgs {
  text: string;
  matched_interest?: string | boolean;
  goal_at_risk?: string | boolean;
}

function flag(v: unknown): string | true | undefined {
  return typeof v === "string" && v !== "" ? v : v === true ? true : undefined;
}

export function missionTools(): ToolSpec[] {
  const missionFinding: ToolSpec<FindingArgs> = {
    name: "mission_finding",
    toolset: MISSION_TOOLSET,
    description:
      "Report something you found while doing your mission task. Set matched_interest when it matches what the mission watches for, goal_at_risk when a success criterion is at risk.",
    schema: obj({
      text: str({ minLength: 1, maxLength: 4000 }),
      matched_interest: opt(str({ maxLength: 500 })),
      goal_at_risk: opt(str({ maxLength: 500 })),
    }),
    available: (ctx) => (ctx.mission ? true : "not a mission task turn"),
    policy: () => null,
    parallelSafe: false,
    timeoutMs: 15_000,
    maxResultBytes: 2_000,
    replay: "unsafe",
    async run(a, ctx) {
      const m = ctx.mission;
      if (!m) throw new ToolError("E_UNAVAILABLE", "mission_finding is only available inside a running mission task");
      if (!ctx.core?.ledgerAppend) throw new ToolError("E_UNAVAILABLE", "no ledger on this node");
      if (typeof a.text !== "string" || a.text.trim() === "") throw new ToolError("E_BAD_REQUEST", "text must be a non-empty string");
      const finding_id = `f-${globalThis.crypto.randomUUID()}`;
      const payload: Record<string, unknown> = { mission_id: m.mission_id, task_id: m.task_id, finding_id, text: a.text, evidence_refs: [] };
      const mi = flag(a.matched_interest);
      const gr = flag(a.goal_at_risk);
      if (mi !== undefined) payload.matched_interest = mi;
      if (gr !== undefined) payload.goal_at_risk = gr;
      const r = await ctx.core.ledgerAppend([{ kind: "mission_finding", payload, session_id: ctx.sessionId, ...(ctx.turnId ? { turn_id: ctx.turnId } : {}) }]);
      return { text: `finding ${finding_id} recorded`, details: { finding_id, event_id: r?.[0]?.event_id } };
    },
  };
  return [missionFinding];
}
