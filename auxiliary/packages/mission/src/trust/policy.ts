// What a mission's mode means for the runner on the working machine (spec 012 decisions 1-2; R197; N22). The runner asks these
// questions instead of comparing mode strings: Apprentice ("advisor") asks before every planned step, Operator asks once at the start
// of the run, Supervisor never waits on the owner (a step it cannot confirm ends the run with a report line). No mode: nothing is asked
// up front, a stuck step still asks.
import { needsRunApproval, type Mode } from "./modes.ts";

/** Apprentice: the owner approves every planned step on this machine before it runs (a task with no planned steps: once). */
export const askBeforeEachStep = (mode: Mode | undefined): boolean => needsRunApproval(mode);

/** Operator: ONE ask on this machine at the start of the run. */
export const askOnceAtStart = (mode: Mode | undefined): boolean => mode === "operator";

/** A step that cannot be confirmed (or an app another mission holds) waits for the owner's answer; Supervisor stops the run instead. */
export const askWhenUnconfirmed = (mode: Mode | undefined): boolean => mode !== "supervisor";

/** A question nobody answered ends the run with a "no answer" line; Supervisor already said why it stopped, so it says nothing more. */
export const reportNoAnswer = (mode: Mode | undefined): boolean => mode !== "supervisor";
