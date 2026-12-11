// R205-A (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md 2.1): the one agent session of a mission on a machine.
// Shared here so the A8 TaskRunner (@trellis/fleet minion/intake.ts) and the mission runner (@trellis/mission runner/mission_session.ts)
// name the same session without the mission package loading @trellis/fleet at runtime.

/** mission:<mission_id>: every task of the mission on this machine runs in it. */
export function missionSessionId(mission_id: string): string {
  return `mission:${mission_id}`;
}
