# `@trellis/scheduler`

Cron schedule parser, at-most-once `Scheduler`, and `node.db` projection (`cron_jobs`, `cron_runs`) for Trellis Aux (E06-S02, spec 005 plan decision 5).

## Defaults

- **Grace window (`DEFAULT_GRACE_S`)**: `600` seconds (10 minutes). On `Scheduler.start()`, a missed run within grace runs once with `trigger: "catchup"`; a missed run outside grace is recorded as a `cron_run` event with `outcome: "missed"`.
- **Overlap policy (`DEFAULT_OVERLAP_POLICY`)**: `"skip"`. If a job's previous run is still running when the next slot (or manual trigger) fires, a `cron_run` with `outcome: "skipped"` is recorded instead of dispatching concurrently.

## Exports

- **Schedule parsing (`src/schedule.ts`)**: `parseSchedule(spec, tz?)`, `next(after, spec, tz?)`, `validateTimeZone(tz)`, `ScheduleError`.
  - Supports 5-field cron (`minute hour dom month dow` with lists, ranges, steps, `*/n`, month/weekday names, classic `dom`/`dow` OR rule), `every <duration>` intervals (`ms|s|m|h|d|w`), and one-shot ISO 8601 timestamps.
  - Uses `Intl.DateTimeFormat` only (no third-party tz library).
  - DST behavior: spring-forward non-existent local times are skipped; fall-back overlapped hours fire once on the first (DST) pass when `hour` is restricted, and every matching real-time pass when `hour` is `*`.
- **Scheduler core (`src/scheduler.ts`)**: `Scheduler`, `DEFAULT_GRACE_S`, `DEFAULT_OVERLAP_POLICY`.
  - Computes `next_run_at` and appends the `cron_job` ledger event **before** calling `dispatch(job, run)` (at-most-once guarantee).
  - One-shot jobs close (`enabled: false`, `next_run_at: ""`) after their run or miss.
- **Projection (`src/projection.ts`)**: `registerProjection(db, opts?)`, `ensureSchedulerSchema(db)`, `applyCronEvent`, `applyCronEvents`, `listJobs`, `getJob`, `listRuns`, `runOutput`, `SCHEDULER_PROJECTION_NAME`, `SCHEDULER_SCHEMA_VERSION`.

## Event shapes (`schema/v1/events.json`)

Both `cron_job` and `cron_run` require `job_id`, `spec`, `next_run_at`, and `outcome`, and may carry optional Wave 0 fields `run_id`, `started_at`, `finished_at`, `agent_id`, `session_id`, `model`, `trigger`:

- `cron_job`:
  - `outcome`: `"created" | "updated" | "scheduled" | "closed" | "disabled"`
  - `next_run_at`: ISO-8601 UTC timestamp, or `""` when closed/disabled
  - Additional config fields projected into `cron_jobs`: `tz`, `grace_s`, `catch_up`, `enabled`, `overlap`, `one_shot`, `skills`, `prompt`
- `cron_run`:
  - `outcome`: `"queued" | "running" | "ok" | "error" | "missed" | "skipped"`
  - `trigger`: `"schedule" | "manual" | "catchup"`
  - `blob_ref` on the ledger event (and `output_ref` in payload when present) stores the run output blob reference returned by `runOutput(run_id)`.

## Wiring into `aux-node` (T044)

`registerProjection` works alongside `@trellis/memory`'s `NodeDb` without altering `@trellis/memory`'s `migrations.schema_version`:

```ts
import { openNodeDb } from "@trellis/memory";
import { registerProjection, Scheduler } from "@trellis/scheduler";

const nodeDb = openNodeDb(dbPath, { vectors });
const schedulerProj = registerProjection(nodeDb, {
  read: (fromSeq, limit) => core.ledgerRead({ from_seq: fromSeq, limit }),
});
await schedulerProj.sync();

const scheduler = new Scheduler({
  jobs: schedulerProj.listJobs(),
  ledger: (events) => core.ledgerAppend(events),
  dispatch: async (job, run) => { /* turn.run with job.prompt, job.model, job.skills */ },
});
await scheduler.start();
```

Scheduler schema versions are tracked in `scheduler_migrations`, and its ledger cursor is stored in `projection_cursor` under `projection = 'scheduler'`.
