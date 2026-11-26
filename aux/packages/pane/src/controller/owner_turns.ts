// Agent control from Agent Chat (card t_62ed9b76; owner Cheng, 26 Nov: the agent reads the apps and controls them by
// the UI). An action the owner asked for in Agent Chat is the owner's own confirmation: while the chat turn that the
// owner's message started is running, the trust-mode gate lets that agent's pane actions through (audit rule
// "owner_chat_request"). Any other action that needs approval is shown in the chat with Approve / Deny buttons
// (ApprovalNotice below); a report per step tells the owner what the agent did.

/** The audit rule recorded on a pane_action the owner asked for in Agent Chat (pane_action.mode_rule). */
export const OWNER_CHAT_RULE = "owner_chat_request";

/** What one step of an owner chat turn did (clicked X, typed Y, the page now shows Z). */
export interface ActionReport {
  pane_id: string;
  step: number;
  kind: string;
  ok: boolean;
  /** "Clicked button "Agents"", from the step summary. */
  summary: string;
  error?: { code: string; message: string };
  /** The page after the step (url and title of the fresh snapshot), when one was taken. */
  url?: string;
  title?: string;
}

export interface OwnerTurn {
  /** Reports of the steps that ran in this turn, in order. */
  readonly reports: ActionReport[];
  end(): void;
}

/**
 * The owner chat turns that are running, per agent. A turn is begun when the owner's message reaches the agent and
 * ended when the agent's answer comes back. The key is the agent id: a pane action carries its agent, not its session.
 */
export class OwnerTurns {
  private readonly open = new Map<string, Set<OwnerTurn>>();

  begin(agentId: string): OwnerTurn {
    const reports: ActionReport[] = [];
    const turn: OwnerTurn = {
      reports,
      end: () => {
        const set = this.open.get(agentId);
        set?.delete(turn);
        if (set && set.size === 0) this.open.delete(agentId);
      },
    };
    let set = this.open.get(agentId);
    if (!set) this.open.set(agentId, (set = new Set()));
    set.add(turn);
    return turn;
  }

  /** True while an owner chat turn of this agent is running. */
  active(agentId: string): boolean {
    return (this.open.get(agentId)?.size ?? 0) > 0;
  }

  /** Adds a step report to every running owner turn of the agent. */
  report(agentId: string, r: ActionReport): void {
    for (const t of this.open.get(agentId) ?? []) t.reports.push(r);
  }
}

/** An approval the agent waits on (or has just got a decision on), for the chat to show. */
export interface ApprovalNotice {
  /** The core approval request id: approvals.decide takes it. */
  request_id: string;
  state: "pending" | "approved" | "denied" | "expired" | "timeout";
  pane_id: string;
  step: number;
  kind: string;
  label: string;
  summary: string;
  /** How long the agent waits for a decision (ms). */
  wait_ms: number;
  /** Epoch ms when the wait ends. */
  deadline: number;
}
