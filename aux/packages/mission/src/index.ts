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
// spec 013 sprint 14 stubs (T171 to T173, T176, T185); updates.createRollout stays namespaced (changes owns createRollout)
export * as rules from "./rules/index.ts";
export * as traces from "./traces/index.ts";
export * as updates from "./updates/index.ts";
export * as backup from "./backup/index.ts";
export { describe, compile, parse, createDrafts, handleRules, diffLines } from "./rules/index.ts";
export { createSpans, metrics, toOtlpJson, createPusher, handleTraces } from "./traces/index.ts";
export { handleUpdates } from "./updates/index.ts";
export { createBackupSchedule, handleBackup } from "./backup/index.ts";
// spec 015 sprint 15 stubs (T196 to T200)
export * as welcome from "./welcome/index.ts";
export * as assist from "./assist/index.ts";
export * as team from "./team/index.ts";
export * as terminal from "./terminal/index.ts";
export { createWelcome, createFlow, handleWelcome, PROVIDER_PRESETS } from "./welcome/index.ts";
export { createAssist, handleAssist } from "./assist/index.ts";
export { createTeam, handleTeam } from "./team/index.ts";
export { createTerminalService, handleTerminal } from "./terminal/index.ts";
// R72 (v0.10.15): learn by watching, Apprentice mode
export * as learn from "./learn/index.ts";
export { LearnService, handleLearnHttp } from "./learn/index.ts";
