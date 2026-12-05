// R122 (Kheira v1.0.6): agent tool `mission_rerun {mission}`. The owner says "run mission X again" or "set up mission X again" in chat;
// the agent calls this with the mission's name or id. It asks the overlord (a ledger event, the same way mission_finding reaches it:
// no new wiring on the node) to set the ended mission up again: the SAME mission goes back to draft, keeps its objective, apps and
// earlier reports, is planned again with the skills learned last time, and the owner approves the new plan once (R112c).
// The overlord answers in the mission's chat; this tool only says the ask went out, in plain words.

import { obj, str } from "@earendil-works/pi-schema";
import { ToolError, type ToolSpec } from "./registry.ts";

export const MISSION_RERUN_TOOLSET = "missions";

export interface MissionRerunArgs {
  mission: string;
}

/** The ledger event kind the overlord reads (aux-node/src/missions.ts). */
export const MISSION_RERUN_EVENT = "mission_rerun_requested";

export const missionRerun: ToolSpec<MissionRerunArgs> = {
  name: "mission_rerun",
  toolset: MISSION_RERUN_TOOLSET,
  description:
    "Run a finished or stopped mission again, when the owner says 'run mission X again' or 'set up mission X again'. Pass the mission's name (or id). The same mission is set up again for a new run: it keeps its objective, apps and earlier reports, is planned again with the skills learned last time, and the owner approves the new plan once in the chat. Only a finished or stopped mission can be run again; a running one cannot. Do not create a new mission for this.",
  schema: obj({
    mission: str({ minLength: 1, maxLength: 200, description: "The mission's name as the owner said it, or its id." }),
  }),
  available: () => true, // like cleanup: always offered; a node with no ledger answers E_UNAVAILABLE and changes nothing
  policy: () => null,
  parallelSafe: false,
  timeoutMs: 15_000,
  maxResultBytes: 2_000,
  replay: "unsafe",
  async run(a, ctx) {
    const name = typeof a.mission === "string" ? a.mission.trim() : "";
    if (name === "") throw new ToolError("E_BAD_REQUEST", "mission must be the mission's name or id");
    if (!ctx.core?.ledgerAppend) throw new ToolError("E_UNAVAILABLE", "no ledger on this node");
    const request_id = `rr-${globalThis.crypto.randomUUID()}`;
    const r = await ctx.core.ledgerAppend([
      {
        kind: MISSION_RERUN_EVENT,
        payload: { request_id, mission: name, by: ctx.agentId, ...(ctx.mission?.mission_id ? { in_mission: ctx.mission.mission_id } : {}) },
        session_id: ctx.sessionId,
        ...(ctx.turnId ? { turn_id: ctx.turnId } : {}),
      },
    ]);
    return {
      text: `Asked to set up "${name}" again. If it is finished or stopped it is planned again for a new run, and the plan comes to the chat for the owner's yes. If it cannot be (it is still running, or the name fits more than one mission), the chat says so.`,
      details: { request_id, event_id: r?.[0]?.event_id },
    };
  },
};

export const missionRerunTools: ToolSpec[] = [missionRerun as ToolSpec];
