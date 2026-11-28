// R31 (v0.10.4): <state>/rules.md, Cheng's four default rules. Created on first start with the default text and never
// overwritten (owner edits win, an empty file means no rules). The agents read it when a session starts
// (agent-runtime/src/default_rules.ts); {{name}} is filled from the Welcome name, so renaming the agent never
// touches the owner's edits.
import { ensureRulesFile } from "../../agent-runtime/src/default_rules.ts";

/** Makes sure <stateDir>/rules.md exists; returns its path. */
export function prepareRulesHome(stateDir: string): string {
  return ensureRulesFile(stateDir);
}
