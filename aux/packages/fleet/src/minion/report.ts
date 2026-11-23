// A8 minion side, report helpers (docs/spec/05-design.md section 4: task.claim/progress/result/blocked, M→O, X).
// Each helper is one fleet event; run_id is looked up from the task the runner holds so callers pass task_id only.

import type { FleetSender, TaskEventKind } from "./types.ts";

/** Block reasons the runner itself emits; other strings (a turn stop_reason, a hook's reason) pass through. */
export const BLOCK_CANCELLED = "cancelled";
export const BLOCK_UNKNOWN_AGENT = "unknown_agent";
export const BLOCK_INVALID_TASK = "invalid_task";

export interface Reporter {
  claim(task_id: string, lease_expires: string): Promise<boolean>;
  progress(task_id: string, text: string): Promise<boolean>;
  result(task_id: string, result_ref: string): Promise<boolean>;
  blocked(task_id: string, reason: string): Promise<boolean>;
}

export interface ReporterOptions {
  sender: FleetSender;
  /** run_id of a task the runner knows; undefined for a task it never accepted. */
  runIdOf: (task_id: string) => string | undefined;
  /** Called when a send fails (link cut); the event is not retried here, the lease keeper renews on reconnect. */
  onSendError?: (kind: TaskEventKind, err: unknown) => void;
}

export function createReporter(opts: ReporterOptions): Reporter {
  const emit = async (kind: TaskEventKind, task_id: string, fields: Record<string, unknown>): Promise<boolean> => {
    const payload: Record<string, unknown> = { task_id, ...fields };
    const run_id = opts.runIdOf(task_id);
    if (run_id !== undefined) payload["run_id"] = run_id;
    try {
      await opts.sender.send(kind, payload);
      return true;
    } catch (err) {
      opts.onSendError?.(kind, err);
      return false;
    }
  };
  return {
    claim: (task_id, lease_expires) => emit("task.claim", task_id, { lease_expires }),
    progress: (task_id, text) => emit("task.progress", task_id, { text }),
    result: (task_id, result_ref) => emit("task.result", task_id, { result_ref }),
    blocked: (task_id, reason) => emit("task.blocked", task_id, { block_reason: reason }),
  };
}
