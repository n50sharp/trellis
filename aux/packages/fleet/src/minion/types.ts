// A8 Fleet services, minion side (docs/spec/03-architecture.md A8, flow 6.2): shared types for the task runner.
// Payload fields follow docs/spec/05-design.md section 4 rows task.assign, task.cancel and
// task.claim/progress/result/blocked. The runner never talks to a socket itself: the core fleet channel and the
// agents API are injected as ports so startFleet(ctx) wires them and tests use a fake core.

/** `task.assign` payload (O→M, X), already verified by the minion core before aux sees it. */
export interface TaskAssign {
  task_id: string;
  run_id: string;
  /** Local agent that runs the task; the runner's default agent when absent. */
  agent?: string;
  /** Task text, or a task object (a mission task carries mission_id, app record and instruction; spec 009 decision 1). */
  body: string | Record<string, unknown>;
  model?: string;
  skills?: string[];
  caps?: unknown;
  request_id?: string;
  /** Set by the overlord for mission tasks (spec 009 decision 1); the minion carries it, never mission state. */
  mission_id?: string;
  /** The app record the task names (spec 009 decision 2); passed through untouched, never hard-coded here. */
  app_id?: string;
  [extra: string]: unknown;
}

/** `task.cancel` payload (O→M, X). */
export interface TaskCancel {
  task_id: string;
  reason?: string;
}

/** M→O task event kinds (durable EVT, origin X). No other kinds are sent. */
export type TaskEventKind = "task.claim" | "task.progress" | "task.result" | "task.blocked";

/**
 * Port to the core fleet channel: wraps core `fleet.send {kind, payload}` (the core signs it with origin aux).
 * A rejected promise means the link is down or the core refused; the runner keeps working (orphan mode).
 */
export interface FleetSender {
  send(kind: TaskEventKind, payload: Record<string, unknown>): Promise<unknown>;
}

export interface TurnRequest {
  agent: string;
  session_id: string;
  turn_id: string;
  text: string;
  model?: string;
  skills?: string[];
  /** This turn's wall-time limit in seconds (aux.v1 turn.run wall_s). Absent: the agent's own default applies. */
  wall_s?: number;
  /** Always "fleet": the agent runtime fences fleet-delivered text as untrusted. */
  trigger: string;
}

export interface TurnOutcome {
  /** end|tool_cap|turn_cap|token_cap|wall_cap|cancelled|error|clarify (aux-api turn.run). */
  stop_reason: string;
  text?: string;
}

/** Port to the existing agents API in aux-node (AgentManager listAgents + running peer turn.run / turn.cancel). */
export interface AgentsPort {
  listAgents(): Promise<ReadonlyArray<{ agent: string }>>;
  runTurn(req: TurnRequest): Promise<TurnOutcome>;
  cancelTurn(agent: string, session_id: string): Promise<void>;
  /** Owner text for the turn running on this session (next model call), or a follow-up for its next turn. */
  steerTurn?(agent: string, session_id: string, text: string, by: string): Promise<void>;
}

/** Timer seam so lease renewal is deterministic in tests. Returns a cancel function. */
export type ScheduleEvery = (fn: () => void, everyMs: number) => () => void;

export const defaultScheduleEvery: ScheduleEvery = (fn, everyMs) => {
  const h = setInterval(fn, everyMs);
  h.unref?.();
  return () => clearInterval(h);
};
