// Trust-mode decision for one pane act (spec 012 design decision 3; tasks.md Contracts). Pure: no I/O.
// SOP rules are data (skills), the matcher runs outside; this table only combines mode, act and the match.
import type { ActInfo, ModeDecision } from "../driver/actions.ts";

export type Mode = "advisor" | "operator" | "supervisor";
export interface SopEntry {
  app_origins?: string[];
  kinds: string[];
  labels?: string[];
  irreversible?: string[];
}

export function modeDecision(input: {
  mode: Mode | null;
  act: ActInfo;
  sop: { hit: boolean; sop?: string; entry?: SopEntry };
}): ModeDecision {
  const { mode, act, sop } = input;
  if (!mode) return { decision: "allow", rule: "no_mode" };
  if (!act.state_changing) return { decision: "allow", rule: "read_only", mode };
  if (mode === "advisor") return { decision: "draft", rule: "advisor_draft", mode };
  if (mode === "operator") return { decision: "confirm", rule: "operator_confirm", mode };
  if (sop.hit) {
    const listed = sop.entry?.irreversible ?? [];
    if (act.irreversible && !listed.includes(act.irreversible_class)) {
      return { decision: "confirm", rule: "sop_irreversible_unlisted", mode };
    }
    return { decision: "allow", rule: sop.sop ? `sop:${sop.sop}` : "sop_hit", mode };
  }
  return { decision: "confirm", rule: "operator_fallback", mode };
}
