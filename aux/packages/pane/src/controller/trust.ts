// Trust-mode decision for one pane act (spec 012 design decision 3). STUB(T157): the body comes with that card.
import type { ActInfo, ModeDecision } from "../driver/actions.ts";
import { PaneControlError } from "./core.ts";

export type Mode = "advisor" | "operator" | "supervisor";
export interface SopEntry {
  app_origins?: string[];
  kinds: string[];
  labels?: string[];
  irreversible?: string[];
}

export function modeDecision(_input: {
  mode: Mode | null;
  act: ActInfo;
  sop: { hit: boolean; sop?: string; entry?: SopEntry };
}): ModeDecision {
  throw new PaneControlError("E_UNAVAILABLE", "modeDecision is not built yet (STUB(T157))");
}
