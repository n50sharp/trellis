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

export interface AgentControl {
  ownerTurns: OwnerTurns;
  approvals: ChatApprovals;
  /** Owner decisions made on this node; PaneController option localDecisions. */
  localDecisions: LocalDecisions;
  /** PaneController onApprovalNotice. */
  onApprovalNotice(agentId: string, notice: ApprovalNotice): void;
}

export function createAgentControl(deps: { now?: () => Date } = {}): AgentControl {
  const localDecisions = new LocalDecisions();
  const approvals = createChatApprovals({
    decide: async (id, decision) => {
      if (!localDecisions.decide(id, decision)) {
        throw Object.assign(new Error("no action on this node waits on that approval any more"), { code: "E_CONFLICT" });
      }
    },
    ...(deps.now ? { now: deps.now } : {}),
  });
  return { ownerTurns: new OwnerTurns(), approvals, localDecisions, onApprovalNotice: (_agentId, n) => approvals.notice(n) };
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
