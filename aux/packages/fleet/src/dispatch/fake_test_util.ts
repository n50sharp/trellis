// Test helpers for dispatch: an in-memory queue that follows the queue projection transitions dispatch relies on
// (ready -> claimed -> running -> done|review|returned; open -> blocked with failures; returned|blocked -> ready),
// and a recording fleet.send port. Not exported from the package.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { DispatchQueue, DispatchRun, DispatchTask, FleetSendPort, QueueKind } from "./types.ts";

export class FakeQueue implements DispatchQueue {
  tasks = new Map<string, DispatchTask>();
  runsById = new Map<string, DispatchRun>();
  recorded: Array<{ kind: QueueKind; payload: Record<string, unknown> }> = [];
  private seq = 0;

  add(t: Partial<DispatchTask> & { task_id: string; assignee: string }): DispatchTask {
    const task: DispatchTask = {
      title: t.task_id,
      body: `do ${t.task_id}`,
      state: "ready",
      priority: 0,
      model: null,
      skills: [],
      mission_id: null,
      app: null,
      failures: 0,
      block_reason: null,
      created_seq: ++this.seq,
      ...t,
    };
    this.tasks.set(task.task_id, task);
    return task;
  }

  addRun(r: DispatchRun): void {
    this.runsById.set(r.run_id, r);
  }

  store = {
    list: (filter: { state?: string | string[]; limit?: number } = {}): DispatchTask[] => {
      const states = filter.state === undefined ? null : Array.isArray(filter.state) ? filter.state : [filter.state];
      return [...this.tasks.values()]
        .filter((t) => states === null || states.includes(t.state))
        .map((t) => ({ ...t }));
    },
    get: (id: string): DispatchTask | null => {
      const t = this.tasks.get(id);
      return t ? { ...t } : null;
    },
    runs: (id: string): DispatchRun[] => [...this.runsById.values()].filter((r) => r.task_id === id).map((r) => ({ ...r })),
  };

  async record(kind: QueueKind, p: Record<string, unknown>): Promise<unknown> {
    const t = this.tasks.get(String(p.task_id));
    if (!t) throw new Error(`task ${String(p.task_id)} not found`);
    const run = typeof p.run_id === "string" ? this.runsById.get(p.run_id) : undefined;
    const openRun = () => {
      if (!run || run.task_id !== t.task_id || run.state === "ended") throw new Error(`run ${String(p.run_id)} is not open`);
      return run;
    };
    switch (kind) {
      case "task_claimed": {
        if (run) {
          if (run.claimed_by !== p.claimed_by || run.state === "ended") throw new Error("does not hold");
          run.lease_expires = (p.lease_expires as string) ?? null;
          break;
        }
        if (t.state !== "ready") throw new Error(`cannot claim a ${t.state} task`);
        if (t.assignee.startsWith("minion:") && t.assignee !== `minion:${String(p.claimed_by)}`) throw new Error("is assigned to");
        this.runsById.set(String(p.run_id), {
          run_id: String(p.run_id),
          task_id: t.task_id,
          claimed_by: String(p.claimed_by),
          state: "claimed",
          lease_expires: (p.lease_expires as string) ?? null,
        });
        t.state = "claimed";
        break;
      }
      case "task_progress":
        if (t.state !== "claimed" && t.state !== "running") throw new Error(`no progress on a ${t.state} task`);
        openRun().state = "running";
        t.state = "running";
        break;
      case "task_result":
        if (t.state !== "claimed" && t.state !== "running") throw new Error(`cannot record on a ${t.state} task`);
        openRun().state = "ended";
        t.state = String(p.outcome);
        break;
      case "task_blocked":
        if (t.state === "done" || t.state === "blocked") throw new Error(`cannot block a ${t.state} task`);
        if (run) openRun().state = "ended";
        if (p.failure === true) t.failures++;
        t.state = "blocked";
        t.block_reason = String(p.block_reason);
        break;
      case "task_assigned":
        if (p.op !== "assign" || !["todo", "ready", "returned", "blocked"].includes(t.state)) throw new Error("cannot re-issue");
        t.state = "ready";
        t.block_reason = null;
        break;
    }
    this.recorded.push({ kind, payload: { ...p } });
    return { applied: true, task_id: t.task_id };
  }
}

export class FakeSend implements FleetSendPort {
  sent: Array<{ kind: string; to: string; payload: Record<string, unknown> }> = [];
  failFor = new Set<string>();
  async send(msg: { kind: string; to: string; payload: Record<string, unknown> }): Promise<unknown> {
    if (this.failFor.has(msg.to)) throw new Error(`link to ${msg.to} down`);
    // Like core fleet.validatePayload: every field the schema/v1 fleet payload marks required must be present.
    for (const f of requiredFields(msg.kind)) {
      if (!(f in msg.payload)) throw new Error(`fleet: ${msg.kind} payload: payload: missing required "${f}"`);
    }
    this.sent.push(msg);
    return { msg_id: `m-${this.sent.length}` };
  }
}

const SCHEMA_DIR = join(import.meta.dirname, "../../../../../schema/v1/fleet/payloads");

/** The `required` list of schema/v1/fleet/payloads/<kind>.json (read from the repo, no network). */
export function requiredFields(kind: string): string[] {
  const schema = JSON.parse(readFileSync(join(SCHEMA_DIR, `${kind}.json`), "utf8")) as { required?: string[] };
  return schema.required ?? [];
}
