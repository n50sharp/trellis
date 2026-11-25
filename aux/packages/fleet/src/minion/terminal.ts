// Minion side of an owner-approved terminal command (spec 015, kinds terminal.run and terminal.out).
// STUB(T201): filled by T201 (term.run through the core, answer terminal.out).

export interface TerminalRunPayload {
  request_id: string;
  command: string;
  approved_by: string;
  timeout_s?: number;
}

export interface TerminalOutPayload {
  request_id: string;
  exit_code: number;
  output: string;
  truncated: boolean;
  decision: "permit" | "ask_approved" | "forbid" | "stopped";
  error?: string;
}

export interface TerminalHandlerDeps {
  /** core API call (term.run) */
  call: (method: string, params?: unknown) => Promise<unknown>;
  /** sends the terminal.out answer to the overlord */
  send: (payload: TerminalOutPayload) => Promise<void>;
  onError: (err: unknown) => void;
}

export interface TerminalHandler {
  onRun(payload: TerminalRunPayload): Promise<void>;
}

export function createTerminalHandler(_deps: TerminalHandlerDeps): TerminalHandler {
  return {
    onRun: () => {
      throw new Error("terminal handler not built");
    },
  };
}
