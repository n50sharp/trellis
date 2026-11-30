// R68 (v0.10.15): a clean-up step. Cheng: "when I put a step to clean-up, not automatically". Only a step the owner wrote
// ("Step 5: clean up", "close the apps") closes the apps a mission opened; nothing else ever closes them. This file only
// recognises such a step from its text; the runner (runner/run.ts) carries it out and fan-out (fanout.ts, work.ts) sends
// it to every machine.

/** What a clean-up step's instruction starts with when the planner (or the owner) normalises it. */
export const CLEANUP_PREFIX = "Clean up:";

const STEP_PREFIX = /^\s*(?:step\s*\d+\s*[:.)\-–—]?\s*|\d+\s*[:.)]\s*)?/i;
// "clean up" alone, or followed by punctuation / a word that says what is cleaned (the apps, the mission...), never "clean up the form data".
const CLEAN_UP = /^(?:clean[\s-]?up|tidy[\s-]?up)\b(?:\s*$|\s*[:,.;!\-–—(]|\s+(?:by|after|when|and|here|everything|all|the\s+(?:apps?|applications?|tabs?|panes?|windows?|mission|session|canvas|canvases))\b)/i;
const CLOSE_APPS =
  /^close\s+(?:(?:all|every|each)(?:\s+of)?\s+(?:the\s+)?|the\s+)(?:apps?|applications?|tabs?|panes?|windows?)\b|^close\s+(?:everything|all)\b|^close\s+what\s+(?:you|we|the\s+mission)\s+opened\b/i;
const MAX_LEN = 160;

/** True when the instruction is itself a clean-up step: it starts with clean up / close the apps (after an optional "Step 5:"). */
export function isCleanupStep(instruction: unknown): boolean {
  if (typeof instruction !== "string") return false;
  const text = instruction.replace(STEP_PREFIX, "").trim();
  if (text === "" || text.length > MAX_LEN) return false;
  return CLEAN_UP.test(text) || CLOSE_APPS.test(text);
}

/** The instruction as a clean-up step: unchanged when it already reads as one, else with the clean-up prefix. */
export function asCleanupStep(instruction: string): string {
  return isCleanupStep(instruction) ? instruction : `${CLEANUP_PREFIX} ${instruction}`.trim();
}
