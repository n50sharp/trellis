// @trellis/mission: overlord A9 mission store, planner and the /mission/ page (E36).
// Wave-0 skeleton (specs/009-missions/tasks.md O9d); filled by T102 (store/), T104 (plan/) and T105 (web/, static/).
// Contracts: schema/v1/events.json mission_created, mission_planned, mission_state_change; docs/spec/05-design.md 3.5
// missions and mission_tasks; aux API mission.create, mission.plan, mission.plan_edit, mission.start.

import path from "node:path";
import { fileURLToPath } from "node:url";

/** Directory of the /mission/ static page (index.html loads board.mjs). */
export const MISSION_STATIC_DIR = path.resolve(fileURLToPath(new URL("../static", import.meta.url)));

/** Mission states (spec 009; schema/v1/events.json mission_state_change). */
export const MISSION_STATES = ["draft", "planned", "running", "blocked", "judging", "done", "failed"] as const;

export type MissionState = (typeof MISSION_STATES)[number];
