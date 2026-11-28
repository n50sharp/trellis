// Approvals in Agent Chat (card t_62ed9b76). An action that needs the owner's approval (a mission step in Operator
// mode, an irreversible click) shows up as a chat message with Approve / Deny buttons instead of waiting where no
// screen offers it. The pane controller announces each approval it waits on (pending) and how it ended; Approve or
// Deny is decided by the page: the overlord's canvas route (/canvas/approvals/<id>, human:<login>, forwarded to the
// minion's broker for a minion pane) or, on a minion's own page, the pane controller's local decision. Never the core's
// approvals.decide over the aux socket: that principal is refused (admin only). The decision releases the waiting action at once; when nobody decides in time
// the chat says so plainly.
import type http from "node:http";

export type ChatApprovalState = "pending" | "approved" | "denied" | "expired" | "timeout";

/** What the pane controller reports (pane/src/controller/owner_turns.ts ApprovalNotice, structurally). */
export interface ApprovalNoticeIn {
  request_id: string;
  state: ChatApprovalState;
  pane_id: string;
  step: number;
  kind: string;
  label: string;
  summary: string;
  wait_ms: number;
  deadline: number;
  /** The minion the approval waits on, when the overlord's chat shows it (the canvas route forwards the decision there). */
  node?: string;
}

export interface ChatApproval {
  request_id: string;
  state: ChatApprovalState;
  label: string;
  summary: string;
  kind: string;
  /** Seconds the agent waits for a decision. */
  wait_s: number;
  /** Epoch ms when the wait ends. */
  deadline: number;
  /** The minion the approval waits on (absent: this node). The panel sends it with the canvas decision. */
  node?: string;
}

/** A chat message that carries an approval; the Agent Chat panel draws Approve / Deny on a pending one. */
export interface ChatApprovalMessage {
  msg_id: string;
  role: "agent";
  text: string;
  at: string;
  approval: ChatApproval;
}

export class ChatApprovalError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ChatApprovals {
  /** The pane controller's announcement (wire it to PaneController onApprovalNotice). */
  notice(n: ApprovalNoticeIn): void;
  /** Calls fn for every notice (the minion forwards them to the overlord's chat); returns the way to stop. */
  subscribe(fn: (n: ApprovalNoticeIn) => void): () => void;
  /** One message per approval, oldest first. */
  messages(): ChatApprovalMessage[];
  /** Approve or deny a pending approval: asks the core, answers the new state. */
  decide(requestId: string, decision: "approve" | "deny"): Promise<{ request_id: string; state: ChatApprovalState }>;
  /** A waiting action on this node asks to hear the owner's decision made here (terminal OK, D14); absent when the node has none. */
  watch?(requestId: string): { done: Promise<"approve" | "deny">; stop(): void };
}

export interface ChatApprovalsDeps {
  /** Records the owner's decision where the waiting action can see it (a minion page: the pane controller, LocalDecisions). */
  decide: (requestId: string, decision: "approve" | "deny") => Promise<unknown>;
  watch?: (requestId: string) => { done: Promise<"approve" | "deny">; stop(): void };
  now?: () => Date;
  max?: number;
}

function words(a: ChatApproval): string {
  return a.summary || a.label || a.kind || "an action";
}

/** The text of the message for the state it is in. */
export function approvalText(a: ChatApproval): string {
  const what = words(a);
  switch (a.state) {
    case "pending":
      return `I need your approval to do this: ${what}. I will wait ${a.wait_s} s.`;
    case "approved":
      return `Approved: ${what}.`;
    case "denied":
      return `Denied: ${what}. I did not run it.`;
    case "timeout":
      return `Timed out: no decision within ${a.wait_s} s, so I did not run: ${what}. Ask me again to retry.`;
    case "expired":
      return `The approval expired before it was used, so I did not run: ${what}. Ask me again to retry.`;
  }
}

export function createChatApprovals(deps: ChatApprovalsDeps): ChatApprovals {
  const now = deps.now ?? (() => new Date());
  const max = deps.max ?? 50;
  const items = new Map<string, { at: string; a: ChatApproval }>();
  const subs = new Set<(n: ApprovalNoticeIn) => void>();

  const message = (id: string, e: { at: string; a: ChatApproval }): ChatApprovalMessage => ({ msg_id: `ap-${id}`, role: "agent", text: approvalText(e.a), at: e.at, approval: { ...e.a } });

  return {
    ...(deps.watch ? { watch: deps.watch } : {}),
    notice(n) {
      if (!n || typeof n.request_id !== "string" || !n.request_id) return;
      const cur = items.get(n.request_id);
      const a: ChatApproval = {
        request_id: n.request_id,
        state: n.state,
        label: n.label ?? "",
        summary: n.summary ?? "",
        kind: n.kind ?? "",
        wait_s: Math.max(1, Math.round((n.wait_ms || 0) / 1000)),
        deadline: n.deadline,
        ...(typeof n.node === "string" && n.node ? { node: n.node } : {}),
      };
      // A decision the owner already gave in the chat stays (the notice that follows says the same).
      items.set(n.request_id, { at: cur?.at ?? now().toISOString(), a });
      while (items.size > max) items.delete(items.keys().next().value as string);
      for (const fn of [...subs]) {
        try {
          fn(n);
        } catch {
          // a listener never breaks the chat
        }
      }
    },
    subscribe(fn) {
      subs.add(fn);
      return () => void subs.delete(fn);
    },
    messages() {
      return [...items].map(([id, e]) => message(id, e));
    },
    async decide(requestId, decision) {
      if (decision !== "approve" && decision !== "deny") throw new ChatApprovalError("E_BAD_REQUEST", "decision must be approve or deny");
      const e = items.get(requestId);
      if (!e) throw new ChatApprovalError("E_NOT_FOUND", "no such approval in this chat");
      if (e.a.state !== "pending") throw new ChatApprovalError("E_CONFLICT", `this approval is already ${e.a.state}`);
      await deps.decide(requestId, decision);
      // The agent's own notice follows; show the decision now so the buttons go away.
      const cur = items.get(requestId);
      if (cur && cur.a.state === "pending") cur.a = { ...cur.a, state: decision === "approve" ? "approved" : "denied" };
      return { request_id: requestId, state: items.get(requestId)!.a.state };
    },
  };
}

const STATUS: Record<string, number> = { E_BAD_REQUEST: 400, E_NOT_FOUND: 404, E_CONFLICT: 409 };

/** POST /mission/api/assist/approval {request_id, decision: "approve"|"deny"}. False when the request is not this route. */
export async function handleChatApprovalHttp(approvals: ChatApprovals, req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
  const url = new URL(req.url || "/", "http://mission.local");
  if (url.pathname !== "/mission/api/assist/approval" || req.method !== "POST") return false;
  const send = (status: number, body: unknown): void => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(JSON.stringify(body));
  };
  try {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
    let body: Record<string, unknown> = {};
    try {
      const v = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (v && typeof v === "object" && !Array.isArray(v)) body = v as Record<string, unknown>;
    } catch {
      throw new ChatApprovalError("E_BAD_REQUEST", "JSON body must be an object");
    }
    if (typeof body.request_id !== "string" || !body.request_id) throw new ChatApprovalError("E_BAD_REQUEST", "request_id is required");
    send(200, await approvals.decide(body.request_id, body.decision as "approve" | "deny"));
  } catch (e) {
    const code = (e as { code?: string }).code ?? "E_INTERNAL";
    send(STATUS[code] ?? 502, { error: { code, message: (e as Error).message } });
  }
  return true;
}
