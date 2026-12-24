// @trellis/scheduler: A7 cron scheduler, schedule parser, and node.db projection.
// Specification references:
// - docs/spec/03-architecture.md A7 (scheduler)
// - docs/spec/05-design.md section 3.2 (cron_job, cron_run), section 3.4 (node.db cron_jobs)
// - docs/spec/01-prd.md E06-S02 (cron expressions, intervals, one-shot, time zones, at-most-once, grace/catch-up)
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 5 (grace 10m default, overlap skip default)

export const PACKAGE = "@trellis/scheduler";

export {
  getTimeZoneFormatter,
  next,
  parseSchedule,
  ScheduleError,
  validateTimeZone,
} from "./schedule.ts";
export type {
  CronField,
  CronSchedule,
  IntervalSchedule,
  OneShotSchedule,
  ParsedSchedule,
} from "./schedule.ts";

export {
  DEFAULT_GRACE_S,
  DEFAULT_OVERLAP_POLICY,
  Scheduler,
} from "./scheduler.ts";
export type {
  CreateJobInput,
  CronJob,
  CronRun,
  DispatchFn,
  DispatchResult,
  JobOutcome,
  LedgerAppendFn,
  OverlapPolicy,
  RunOutcome,
  RunTrigger,
  SchedulerClock,
  SchedulerOptions,
} from "./scheduler.ts";

export {
  applyCronEvent,
  applyCronEvents,
  ensureSchedulerSchema,
  getJob,
  listJobs,
  listRuns,
  registerProjection,
  runOutput,
  SCHEDULER_PROJECTION_NAME,
  SCHEDULER_SCHEMA_VERSION,
} from "./projection.ts";
export type {
  DbTarget,
  ListJobsFilter,
  NodeDbLike,
  ReadFn,
  RegisterProjectionOptions,
  SchedulerProjection,
  SyncResult,
} from "./projection.ts";
