// Types for the /mission/ web shell and API routes (spec 009 design decisions 1, 5, 7;
// schema/v1/aux-api.json mission.create, mission.plan, mission.plan_edit, mission.start;
// docs/spec/05-design.md section 3.5).

import type { MissionState } from "../index.ts";
import type { MissionBlock } from "../plan/resume.ts";
import type { LeftoversService } from "../cleanup/types.ts";
import type { CreateParams } from "../store/api.ts";

export type { MissionBlock } from "../plan/resume.ts";

export interface AppRecord {
  app_id: string;
  name?: string;
  source: "web" | "desktop";
  origin?: string;
  command?: string;
}

export type MissionAppRef = string | AppRecord;

export interface TimeWindow {
  from?: string;
  to?: string;
  tz?: string;
}

export interface MissionFields {
  objective?: string;
  success_criteria?: string[];
  scope?: string;
  area_asset?: string;
  apps?: MissionAppRef[];
  time_window?: TimeWindow | null;
  constraints?: string[];
  interests?: string[];
  /** Spec 015: sub-objectives, roles and systems travel inside `fields`; stores them. */
  sub_objectives?: string[];
  roles?: MissionRole[];
  systems?: string[];
  /** The machines the owner picked for the mission (name, short name or node id). */
  machines?: string[];
  /** How the planner plans it: "steps" (the default) or "cards". */
  plan_style?: "steps" | "cards";
}

export interface MissionRole {
  name: string;
  does: string;
}

export interface MissionRecord {
  mission_id: string;
  text: string;
  /** Optional human-readable name; absent for missions created without one. */
  name?: string;
  objective: string;
  success_criteria: string[];
  scope: string;
  area_asset?: string;
  apps: MissionAppRef[];
  time_window?: TimeWindow | null;
  constraints: string[];
  interests: string[];
  state: MissionState;
  plan_revision: number;
  planned_by?: string;
  created_at: string | number;
  report_ref?: string;
  /** Why the mission ended (e.g. "stopped by ..."); present when set on failed. */
  state_reason?: string;
  /** True when failed only because the owner stopped it (can Continue from the step it stopped at). */
  stopped?: boolean;
  archived?: boolean;
  archived_at?: string | null;
  archived_by?: string | null;
  /** Why a blocked mission is blocked (approval | cap | error, the plain line, the task, machine and step); present only while the state is blocked. */
  block?: MissionBlock;
}

export interface PlanStep {
  step_no: number;
  instruction: string;
  assignee: string;
  app?: MissionAppRef;
  app_id?: string;
  app_origin?: string;
  criterion_refs?: number[];
  task_id?: string;
  goal?: string;
  done_when?: string;
  kind?: "once" | "watch";
  every_s?: number;
  for_min?: number;
  way_hint?: "direct" | "agent" | { skill: string; inputs: Record<string, string> };
}

export interface MissionPlan {
  mission_id: string;
  revision: number;
  steps: PlanStep[];
  planned_by?: string;
}

export interface CreateMissionInput {
  text: string;
  name?: string;
  fields?: MissionFields;
  /** The trust mode the mission starts in; absent means the configured default. */
  mode?: CreateParams["mode"];
}

/** Edits to a draft or planned mission's setup; only what is present changes (a list sent empty is cleared). */
export interface UpdateMissionInput {
  text?: string;
  name?: string;
  fields?: MissionFields;
}

export interface EditPlanInput {
  mission_id: string;
  revision: number;
  steps: PlanStep[];
}

export interface StartMissionResult {
  mission_id: string;
  state: MissionState;
  task_ids: string[];
  /** Start asked the owner for the one plan approval; the run starts when it is approved (nothing started yet). */
  awaiting_plan_approval?: boolean;
}

/** POST /mission/api/<id>/continue: the blocked task went back to the same machine, from the step it stopped at. */
export interface ContinueMissionResult {
  mission_id: string;
  state: MissionState;
  task_id: string;
  node: string;
  step: number;
  steps: number;
}

/** POST /mission/api/<id>/stop: the mission ended failed with the reason. */
export interface StopMissionResult {
  mission_id: string;
  state: MissionState;
  reason: string;
}

export interface CleanupMissionsResult {
  archived: number;
  count: number;
  mission_ids: string[];
}

export interface DeleteMissionResult {
  mission_id: string;
}

export interface DeleteArchivedResult {
  deleted: number;
  mission_ids: string[];
}

export interface MissionWebService {
  listMissions(opts?: { includeArchived?: boolean }): Promise<MissionRecord[]> | MissionRecord[];
  createMission(
    input: CreateMissionInput,
    actor?: string,
  ): Promise<{ mission: MissionRecord } | MissionRecord> | { mission: MissionRecord } | MissionRecord;
  getPlan(
    missionId: string,
  ):
    | Promise<{ mission: MissionRecord; plan: MissionPlan | null } | null>
    | { mission: MissionRecord; plan: MissionPlan | null }
    | null;
  editPlan(
    input: EditPlanInput,
    actor?: string,
  ): Promise<{ revision: number; plan?: MissionPlan }> | { revision: number; plan?: MissionPlan };
  startMission(
    missionId: string,
    actor?: string,
  ): Promise<StartMissionResult> | StartMissionResult;
  /** Continue a mission blocked by a cap or an error, or stopped by the owner (an approval block answers E_CONFLICT). */
  continueMission?(missionId: string, actor: string): Promise<ContinueMissionResult> | ContinueMissionResult;
  /** Stop a running or blocked mission (owner login): it ends failed with "stopped by <login>: <reason>". */
  stopMission?(missionId: string, actor: string): Promise<StopMissionResult> | StopMissionResult;
  /**
   * The owner's bare Stop in a mission's chat: a running or blocked mission is ended like the Stop button does it, and `said` is the plain line
   * for the chat; null when the mission is neither running nor blocked (nothing to end).
   */
  stopIfOpen?(missionId: string, actor: string): Promise<{ said: string } | null>;
  /**
   * The owner says the mission is done in its chat ("the mission is done", "mission successful", "it worked"): a step that
   * waits for the owner is answered "worked" first (so it is learned from), the open tasks are cancelled on every machine, the owner's
   * mission_goal_confirmed is recorded and the mission ends done (judge/confirm.ts ownerConfirm); the report says "confirmed by the owner".
   * `said` is the plain line for the chat; null when the mission has already ended or never started (nothing to confirm).
   */
  ownerConfirm?(missionId: string, actor: string): Promise<{ said: string } | null>;
  /**
   * Set an ended mission (done, or stopped) up again: the same mission goes back to draft and is planned again for a new run, with the
   * skills learned last time (owner login). Anything not ended answers E_CONFLICT.
   */
  rerunMission?(missionId: string, actor: string): Promise<{ mission: MissionRecord }> | { mission: MissionRecord };
  archiveMission?(
    missionId: string,
    actor?: string,
  ): Promise<{ mission: MissionRecord }> | { mission: MissionRecord };
  unarchiveMission?(
    missionId: string,
    actor?: string,
  ): Promise<{ mission: MissionRecord }> | { mission: MissionRecord };
  /** A chat instruction becomes a task on a machine under the mission; a draft or planned mission starts running. */
  takeWork?(input: { mission_id: string; node: string; machine_name: string; request: { instruction: string; steps?: string[]; watch?: { every_minutes?: number; until?: string }; report_when?: string }; by?: string; nonce?: string }): Promise<{ task_id: string; created: boolean; was: string; state: string }>;
  /** A watch alert recorded as a finding of the mission. */
  recordFinding?(input: { mission_id: string; task_id: string; text: string }): Promise<{ finding_id: string }>;
  /** Stop a chat job's task on its machine. */
  cancelWorkTask?(task_id: string, node: string): Promise<void>;
  /** Save setup edits (PATCH /mission/api/missions/<id>); a planned mission goes back to draft. */
  updateMission?(
    missionId: string,
    input: UpdateMissionInput,
    actor?: string,
  ): Promise<{ mission: MissionRecord }> | { mission: MissionRecord };
  cleanupMissions?(
    input: { keep?: string[] },
    actor?: string,
  ): Promise<CleanupMissionsResult> | CleanupMissionsResult;
  /**
   * A real Delete (DELETE /mission/api/missions/<id>). The mission leaves every list for good; the audit ledger
   * keeps a mission_deleted marker. A running mission is refused (E_CONFLICT).
   */
  deleteMission?(missionId: string, actor?: string): Promise<DeleteMissionResult> | DeleteMissionResult;
  /** "Delete all archived" (POST /mission/api/missions/delete-archived). */
  deleteArchivedMissions?(actor?: string): Promise<DeleteArchivedResult> | DeleteArchivedResult;
  /** Leftovers for the agent tool `cleanup` (GET /mission/api/leftovers, POST /mission/api/leftovers/clean); bound late by the node. */
  cleanup?: LeftoversService;
}

export class MissionWebError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable = false) {
    super(message);
    this.name = "MissionWebError";
    this.code = code;
    this.retryable = retryable;
  }
}
