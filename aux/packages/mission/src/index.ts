// @trellis/mission: overlord A9 mission store, planner and the /mission/ page (E36).
// Wave-0 skeleton (specs/009-missions/tasks.md O9d); filled by T102 (store/), T104 (plan/) and T105 (web/, static/).
// Contracts: schema/v1/events.json mission_created, mission_planned, mission_state_change; docs/spec/05-design.md 3.5
// missions and mission_tasks; aux API mission.create, mission.plan, mission.plan_edit, mission.start.

import path from "node:path";
import { fileURLToPath } from "node:url";

/** Directory of the /mission/ static page (index.html loads board.mjs). */
export const MISSION_STATIC_DIR = path.resolve(fileURLToPath(new URL("../static", import.meta.url)));

export { MISSION_STATES, MISSION_TRANSITIONS, canTransition, isMissionState, type MissionState } from "./store/states.ts";
export {
  MissionStore,
  MISSION_PROJECTION,
  type AppRecord,
  type Mission,
  type MissionTask,
  type NewMissionRow,
  type TimeWindow,
} from "./store/store.ts";
export {
  MissionProjection,
  MISSION_EVENT_KINDS,
  appProblem,
  isMissionEventKind,
  type ApplyResult,
  type MissionEvent,
  type MissionEventKind,
} from "./store/projection.ts";
export {
  Missions,
  MISSION_STORE_METHODS,
  missionHandlers,
  ulid,
  type AppendFn,
  type CreateParams,
  type MissionFields,
  type MissionsOptions,
  type MissionStoreMethod,
  type RecordResult,
  type TransitionParams,
} from "./store/api.ts";
export { createOps, type Ops, type OpsDeps } from "./ops/index.ts";

// spec 011 stubs (T142, T148, T149)
export * as changes from "./changes/index.ts";
export * as gap from "./gap/index.ts";
export * as notify from "./notify/index.ts";
export { createGapHandler } from "./gap/index.ts";
export { handleChanges, createRollout } from "./changes/index.ts";
// spec 012 trust-mode stubs (T156 to T162, T164)
export * from "./trust/index.ts";
export { createNotifier, createTelegramChannel, parseNotifyConfig } from "./notify/index.ts";
