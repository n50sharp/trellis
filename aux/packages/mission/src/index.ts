// @trellis/mission: overlord mission store, planner and the /mission/ page.
// Wave-0 skeleton (specs/009-missions/tasks.md O9d); filled by (store/), (plan/) and (web/, static/).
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

// The ports the overlord fills (aux-node overlord_*.ts, v1.2.0 N17): one name each, so the node types its adapters once.
export { MissionWebError } from "./web/types.ts";
export type {
  CreateMissionInput,
  MissionPlan,
  MissionRecord,
  MissionWebService,
  PlanStep as WebPlanStep,
  StartMissionResult,
  UpdateMissionInput,
} from "./web/types.ts";
export type { AskSkills, BusyRun, FanoutDeps, MinionInfo, PlanStep, PlanTurnDeps, RunTurnFn } from "./plan/index.ts";
export type { BlockedTask, ContinueDeps, MissionBlock } from "./plan/resume.ts";
export type { GapDeps, TaskBlockedGap } from "./gap/index.ts";
export type { RolloutDeps } from "./changes/rollout.ts";
export type { ChatEvent } from "./chat/project.ts";
export type { ChatTask, ChatTasksPort, MissionChatOptions } from "./chat/api.ts";
export type { NotificationRow, NotificationsPort } from "./chat/alerts.ts";
export type { GoalJudgeOptions, JudgeTurnDeps } from "./judge/index.ts";
export type { KanbanEvent } from "./kanban/project.ts";
export type { MissionReport } from "./kanban/report.ts";
export type { AppHost, MissionAgentPort, MissionRunner, StepPort, StepResult, TaskSteer } from "./runner/index.ts";
export type { FindingContext, FindingPane } from "./findings/index.ts";
export type { LedgerEventLike } from "./traces/spans.ts";
export type { Modes } from "./trust/modes.ts";

// Spec 011 stubs
export * as changes from "./changes/index.ts";
export * as gap from "./gap/index.ts";
export * as notify from "./notify/index.ts";
export { createGapHandler } from "./gap/index.ts";
export { createRollout } from "./changes/index.ts";
// Spec 012 trust-mode stubs
export * from "./trust/index.ts";
export { createNotifier, createTelegramChannel, parseNotifyConfig } from "./notify/index.ts";
// Spec 013 sprint 14 stubs; updates.createRollout stays namespaced (changes owns createRollout)
export * as rules from "./rules/index.ts";
export * as traces from "./traces/index.ts";
export * as updates from "./updates/index.ts";
export * as backup from "./backup/index.ts";
export { describe, compile, parse, createDrafts, handleRules, diffLines } from "./rules/index.ts";
export { createSpans, metrics, toOtlpJson, createPusher, handleTraces } from "./traces/index.ts";
export { handleUpdates } from "./updates/index.ts";
export { createBackupSchedule, handleBackup } from "./backup/index.ts";
// Spec 015 sprint 15 stubs
export * as welcome from "./welcome/index.ts";
export * as assist from "./assist/index.ts";
export * as team from "./team/index.ts";
export * as terminal from "./terminal/index.ts";
export { createWelcome, createFlow, handleWelcome, PROVIDER_PRESETS } from "./welcome/index.ts";
export { createAssist, handleAssist } from "./assist/index.ts";
export { createTeam, handleTeam } from "./team/index.ts";
export { createTerminalService, handleTerminal } from "./terminal/index.ts";
// Learn by watching, Apprentice mode
export * as learn from "./learn/index.ts";
export { LearnService, handleLearnHttp } from "./learn/index.ts";
