// Agent control from Agent Chat (cards t_62ed9b76, t_340f7b05), the node's shared pieces: the owner chat turns the pane
// controller consults (an action the owner asked for passes the trust-mode gate, rule owner_chat_request) and the
// approvals the chat shows with Approve / Deny. main.ts makes ONE of these and hands it to startPanes (controller) and
// to the minion pages (chat + route); the controller announces, the buttons decide:
//  - overlord page: the browser POSTs the core canvas route /canvas/approvals/<id> (human:<login>; for a minion pane the
//    core forwards it to that node's broker). This is what Plan & approvals uses.
//  - minion page: the decision lands on the pane controller itself (LocalDecisions) and ends the wait at once.
// Never the core's approvals.decide over the aux socket: that principal is 'aux' (PermAux) and approvals.decide is
// PermAdmin only (core/internal/api/api.go MethodPermissions), so the core refuses it.
import { LocalDecisions, OwnerTurns, type ApprovalNotice } from "../../pane/src/index.ts";
import { createChatApprovals, type ChatApprovals } from "../../mission/src/assist/index.ts";
import { stopAllApprovals, stopApproval } from "../../pane/src/controller/act.ts";

export interface AgentControl {
  ownerTurns: OwnerTurns;
  approvals: ChatApprovals;
  /** Owner decisions made on this node; PaneController option localDecisions. */
  localDecisions: LocalDecisions;
  /** PaneController onApprovalNotice. */
  onApprovalNotice(agentId: string, notice: ApprovalNotice): void;
  /**
   * D41: the owner's Stop. Closes every approval request still open in the chat (cancelled) AND ends every pane action that
   * waits on one, at once. Answers how many chat requests were closed. approvals.cancel / cancelAll do the same.
   * D42: the minion server's POST /ops/stop (minion_pages.ts) calls this.
   */
  stopAll(): number;
}

export function createAgentControl(deps: { now?: () => Date } = {}): AgentControl {
  const localDecisions = new LocalDecisions();
  const approvals = createChatApprovals({
    decide: async (id, decision) => {
      if (!localDecisions.decide(id, decision)) {
        throw Object.assign(new Error("no action on this node waits on that approval any more"), { code: "E_CONFLICT" });
      }
    },
    watch: (id) => localDecisions.watch(id),
    ...(deps.now ? { now: deps.now } : {}),
  });
  // D41: closing a request in the chat (the owner's Stop: POST /mission/api/assist/approval {decision: cancel}) also wakes the
  // pane action that waits on it, so nothing waits on a request that is closed.
  // A pane action ends as "stopped"; a terminal OK watcher (exec_approval.watch) has no such wake-up, so it hears a Deny.
  const release = (requestId: string): void => {
    if (!stopApproval(requestId)) localDecisions.decide(requestId, "deny");
  };
  const closing: ChatApprovals = {
    ...approvals,
    cancel(requestId) {
      const closed = approvals.cancel(requestId);
      release(requestId);
      return closed;
    },
    cancelAll() {
      const open = approvals.messages().filter((m) => m.approval.state === "pending").map((m) => m.approval.request_id);
      const n = approvals.cancelAll();
      for (const id of open) release(id);
      stopAllApprovals(); // actions that wait on a request the chat does not list
      return n;
    },
  };
  return { ownerTurns: new OwnerTurns(), approvals: closing, localDecisions, onApprovalNotice: (_agentId, n) => approvals.notice(n), stopAll: () => closing.cancelAll() };
}

/** What the agent did in an owner chat turn, as lines for the chat reply ("Clicked ...; the page now shows ..."). */
export function reportLines(reports: ReadonlyArray<{ ok: boolean; summary: string; error?: { code: string; message: string }; url?: string; title?: string }>): string[] {
  const out: string[] = [];
  reports.forEach((r, i) => {
    out.push(r.ok ? `${i + 1}. ${r.summary}` : `${i + 1}. ${r.summary} - did not work (${r.error?.code ?? "failed"}${r.error?.message ? `: ${r.error.message}` : ""})`);
  });
  const last = [...reports].reverse().find((r) => r.url);
  if (last) out.push(`The page now shows: ${last.title ? `"${last.title}" at ` : ""}${last.url}`);
  return out;
}

/**
 * Agent bus methods for the terminal OK (D14). The agent loop runs in its own process; it announces each terminal
 * approval to this node's chat (exec_approval.notice) and, on a minion page, waits here for the owner's decision
 * (exec_approval.watch resolves {decision} or {decision:null} after wait_ms; exec_approval.unwatch ends it).
 */
export function execApprovalBusHandlers(approvals: ChatApprovals): Record<string, (agent: string, params: unknown) => Promise<unknown>> {
  const stops = new Map<string, () => void>();
  return {
    "exec_approval.notice": async (_agent, params) => {
      const n = (params ?? {}) as Record<string, unknown>;
      if (typeof n.request_id !== "string" || !n.request_id) return { ok: false };
      approvals.notice(n as never);
      return { ok: true };
    },
    "exec_approval.watch": async (_agent, params) => {
      const p = (params ?? {}) as { request_id?: unknown; wait_ms?: unknown };
      const id = typeof p.request_id === "string" ? p.request_id : "";
      const w = id ? approvals.watch?.(id) : undefined;
      if (!w) return { decision: null };
      const waitMs = typeof p.wait_ms === "number" ? Math.min(Math.max(p.wait_ms, 1), 130_000) : 130_000;
      return await new Promise((resolve) => {
        const timer = setTimeout(() => finish(null), waitMs);
        const finish = (d: "approve" | "deny" | null): void => {
          clearTimeout(timer);
          stops.delete(id);
          w.stop();
          resolve({ decision: d });
        };
        stops.set(id, () => finish(null));
        void w.done.then(finish);
      });
    },
    "exec_approval.unwatch": async (_agent, params) => {
      const id = (params as { request_id?: unknown } | undefined)?.request_id;
      if (typeof id === "string") stops.get(id)?.();
      return { ok: true };
    },
  };
}
