// Mission states and the state machine (specs/009-missions/spec.md scenario 1, design decisions 1 and 10;
// schema/v1/events.json mission_state_change): draft -> planned -> running <-> blocked -> judging -> done | failed; done | failed -> draft (set up again).

/** Mission states (spec 009; schema/v1/events.json mission_state_change). */
export const MISSION_STATES = ["draft", "planned", "running", "blocked", "judging", "done", "failed"] as const;

export type MissionState = (typeof MISSION_STATES)[number];

/**
 * Legal transitions. `failed` is a deliberate end state (decision 10): reachable once work started (running,
 * blocked) or from judging; `done` requires the goal judgement, so only judging leads there.
 */
export const MISSION_TRANSITIONS: Readonly<Record<MissionState, readonly MissionState[]>> = {
  draft: ["planned"],
  planned: ["running"],
  running: ["blocked", "judging", "failed"],
  blocked: ["running", "failed"],
  judging: ["done", "failed"],
  // An ended mission (done, or failed/stopped) can be set up again: it goes back to draft, keeps its objective, apps and
  // earlier run reports, and is planned and run again as a new run. Nothing else leaves an end state.
  done: ["draft"],
  failed: ["draft"],
};

export function isMissionState(v: unknown): v is MissionState {
  return typeof v === "string" && (MISSION_STATES as readonly string[]).includes(v);
}

export function canTransition(from: MissionState, to: MissionState): boolean {
  return MISSION_TRANSITIONS[from].includes(to);
}

/** True when a mission's failed state reason records that the owner stopped it (not a real failure). */
export function isStoppedReason(reason: unknown): boolean {
  return typeof reason === "string" && /^stopped by /i.test(reason.trim());
}
