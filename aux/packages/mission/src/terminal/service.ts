// Owner-approved terminal requests: awaiting_approval, approve or deny, run through the fleet, result back
// (spec 015, tasks.md 'HTTP shapes' /mission/api/terminal). The ONLY approval gate of sprint 15 is this one.
// STUB(T200): filled by T200.
export type TerminalState = "awaiting_approval" | "running" | "done" | "denied" | "expired" | "refused" | "failed";

export interface TerminalRow {
  request_id: string;
  node: string;
  command: string;
  by: string;
  state: TerminalState;
  exit_code?: number;
  output?: string;
  truncated?: boolean;
  bytes?: number;
  duration_ms?: number;
  decision?: string;
  at: string;
}

export interface TerminalDeps {
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; [k: string]: unknown }>) => Promise<unknown>;
  /** fleet.send through the core port */
  send: (node: string, kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  /** pushes {request_id, state} on the SSE event "terminal" */
  emit?: (ev: { request_id: string; state: TerminalState }) => void;
  now?: () => Date;
}

export interface TerminalService {
  request(input: { node: string; command: string }, login: string): Promise<{ request_id: string; node: string; command: string; state: "awaiting_approval"; expires_at: string }>;
  decide(requestId: string, decision: "approve" | "deny", login: string): Promise<{ request_id: string; state: "running" | "denied" }>;
  list(after?: string): Promise<TerminalRow[]>;
}

export function createTerminalService(_deps: TerminalDeps): TerminalService {
  const notBuilt = (): never => {
    throw new Error("terminal not built");
  };
  return { request: notBuilt, decide: notBuilt, list: notBuilt };
}
