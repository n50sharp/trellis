// D108d (Kheira v1.0.7): a saved skill never starts with a step that only opens a popover or menu the next step does not use.
// The recorder marks such a click (LearnTarget.idleOpener); this drops the marked steps from the START of a skill before it is saved.
// Why: a fresh load of the page does not show the popover, so a skill that starts by clicking it fails at its first step (effibit01, 5 Dec).
import type { LearnStep } from "./types.ts";

/** The steps without the leading idle openers, how many were dropped, and no `idleOpener` mark left on any step (it is not saved). */
export function dropIdleOpeners(steps: LearnStep[]): { steps: LearnStep[]; lead: number } {
  let lead = 0;
  // never drop down to nothing: a skill of only one opener keeps it
  while (lead < steps.length - 1) {
    const s = steps[lead];
    if (s && (s.kind === "click" || s.kind === "select") && s.target.idleOpener === true) lead++;
    else break;
  }
  const kept = steps.slice(lead).map((s) => {
    if ((s.kind === "click" || s.kind === "select") && s.target.idleOpener !== undefined) {
      const { idleOpener: _drop, ...target } = s.target;
      return { ...s, target } as LearnStep;
    }
    return s;
  });
  return { steps: kept, lead };
}
