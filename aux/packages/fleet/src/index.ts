// @trellis/fleet: overlord A9 work queue and dispatch, minion A8 task intake (E31).
// Wave-0 skeleton (specs/009-missions/tasks.md O9d); filled by T099 (queue/), T100 (minion/) and T101 (dispatch/).
// Wire contract: docs/spec/05-design.md section 4 (task.* kinds) and 3.5 (fleet.db tasks); aux API fleet.tasks.*.

export * as queue from "./queue/index.ts";
export * from "./queue/index.ts"; // flat names kept for T099 callers
export * as minion from "./minion/index.ts";
export * as dispatch from "./dispatch/index.ts";

/** Fleet kinds this package sends or receives (schema/v1/fleet/kinds.json, spec 009 O9a). */
export const TASK_KINDS = [
  "task.assign",
  "task.cancel",
  "task.claim",
  "task.progress",
  "task.result",
  "task.blocked",
] as const;

export type TaskKind = (typeof TASK_KINDS)[number];

// spec 011 stubs (T140, T145, T146)
export * as fleetmem from "./fleetmem/index.ts";
export * as changes from "./changes/index.ts";
export * from "./minion/change.ts";
export { createUpdater, type IntakeHandle, type Updater } from "./minion/update.ts"; // spec 013 T176
export { createTerminalHandler, type TerminalHandler, type TerminalHandlerDeps, type TerminalOutPayload, type TerminalRunPayload } from "./minion/terminal.ts"; // spec 015 T201
