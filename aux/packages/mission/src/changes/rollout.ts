// T149: mission change rollout (spec 011 design decision 6, scenarios 5 and 6).
// Approved: push the new fleet-memory items to the mission's minions, then, once a minion has reported the version
// (task.progress, or memory.pull since >= version, or 60 s), re-issue the blocked needs_change task as a fresh task
// and close the waiting one with a final task_blocked {final: true, reissued_as}.
// Rejected: append mission_change with the note; the task stays blocked.
import type { LedgerAppendEventInput } from "@trellis/aux-sdk";

import { pushToNodes, type ServeDeps } from "../../../fleet/src/fleetmem/serve.ts";
import type { AppendFn } from "../store/api.ts";
import type { ChatFleetPort, ChatTasksPort } from "../chat/api.ts";

export interface DecidedProposal {
  proposal_id: string;
  mission_id?: string;
  task_id?: string;
  tier: string;
  decision: "approved" | "rejected";
  decided_by: string;
  note?: string;
  /** Memory version recorded by decideChange. */
  version?: number;
}

export interface RolloutDeps {
  fleetmem: ServeDeps;
  tasks: ChatTasksPort;
  append: AppendFn;
  fleet: ChatFleetPort;
  /** Wait for a minion's report, ms (default 60 s). */
  reportTimeoutMs?: number;
}

export interface Rollout {
  onChangeDecided(p: DecidedProposal): Promise<void>;
  /** A minion's task.progress, or memory.pull {since_version}. */
  onMinionReport(node: string, since_version?: number): void;
}

export function createRollout(deps: RolloutDeps): Rollout {
  const done = new Set<string>();
  const waiting = new Map<string, { version: number; resolve: () => void }[]>();
  const timeout = deps.reportTimeoutMs ?? 60_000;

  const waitFor = (node: string, version: number) =>
    new Promise<void>((resolve) => {
      const t = setTimeout(resolve, timeout);
      (waiting.get(node) ?? waiting.set(node, []).get(node)!).push({ version, resolve: () => (clearTimeout(t), resolve()) });
    });

  return {
    onMinionReport(node, since) {
      const rest = (waiting.get(node) ?? []).filter((w) => {
        if (since !== undefined && since < w.version) return true;
        w.resolve();
        return false;
      });
      waiting.set(node, rest);
    },
    async onChangeDecided(p) {
      if (!p.mission_id || done.has(p.proposal_id)) return;
      done.add(p.proposal_id);
      const ev: LedgerAppendEventInput = {
        kind: "mission_change" as LedgerAppendEventInput["kind"],
        payload: {
          mission_id: p.mission_id,
          proposal_id: p.proposal_id,
          tier: p.tier,
          decision: p.decision,
          approved_by: p.decided_by.startsWith("human:") ? p.decided_by : `human:${p.decided_by}`,
          ...(p.note ? { note: p.note } : {}),
          ...(p.version !== undefined ? { version: p.version } : {}),
        },
        sensitivity: "internal",
      };
      await deps.append([ev]);
      if (p.decision !== "approved") return;
      const mine = deps.tasks.list(p.mission_id);
      const nodes = [...new Set(mine.map((t) => t.minion ?? t.assignee).filter((a) => a.startsWith("minion:")).map((a) => a.slice("minion:".length)))];
      const version = p.version ?? 0;
      const reported = Promise.all(nodes.map((n) => waitFor(n, version)));
      await pushToNodes(deps.fleetmem, nodes, Math.max(0, version - 1));
      const blocked = p.task_id ? deps.tasks.get(p.task_id) : null;
      if (!blocked) return;
      await reported;
      // The same step again: its app record and a mission body (the minion's mission runner opens the task's app).
      const instruction = blocked.instruction ?? `task ${blocked.task_id}`;
      const origin = blocked.app && typeof blocked.app.origin === "string" ? blocked.app.origin : undefined;
      const created = await deps.tasks.create({
        idempotency_key: `change:${p.proposal_id}`,
        title: instruction,
        body: JSON.stringify({ mission_id: p.mission_id, instruction, ...(origin ? { app_origin: origin } : {}) }),
        assignee: blocked.assignee,
        mission_id: p.mission_id,
        ...(blocked.app ? { app: blocked.app } : {}),
      });
      // The waiting task is closed by its re-issue (a final block naming the new task): the mission state follows the
      // re-issued step (findings/consume.ts drive, kanban Done), not a needs_change block nobody will lift.
      const reissued = created?.task?.task_id;
      await deps.append([
        {
          kind: "task_blocked" as LedgerAppendEventInput["kind"],
          payload: {
            task_id: blocked.task_id,
            run_id: "",
            block_reason: "needs_change",
            detail: reissued ? `re-issued as ${reissued} after change ${p.proposal_id}` : `re-issued after change ${p.proposal_id}`,
            final: true,
            mission_id: p.mission_id,
            ...(reissued ? { reissued_as: reissued } : {}),
          },
          sensitivity: "internal",
        },
      ]);
    },
  };
}
