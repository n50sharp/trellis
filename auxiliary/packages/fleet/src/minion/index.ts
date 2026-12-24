// A8 Fleet services, minion side (docs/spec/03-architecture.md A8, flow 6.2): public API of the minion task runner.
export { DEFAULT_LEASE_MS, TaskRunner, onTask, sha256Ref, turnText } from "./intake.ts";
export type { TaskContext, TaskHook, TaskHookResult, TaskRunnerOptions, TaskState } from "./intake.ts";
export { LeaseKeeper } from "./lease.ts";
export type { LeaseKeeperOptions } from "./lease.ts";
export { BLOCK_CANCELLED, BLOCK_INVALID_TASK, BLOCK_UNKNOWN_AGENT, createReporter } from "./report.ts";
export type { Reporter, ReporterOptions } from "./report.ts";
export type {
  AgentsPort, FleetSender, ScheduleEvery, TaskAssign, TaskCancel, TaskEventKind, TurnOutcome, TurnRequest,
} from "./types.ts";
export { createUpdater, type IntakeHandle, type Updater } from "./update.ts";
