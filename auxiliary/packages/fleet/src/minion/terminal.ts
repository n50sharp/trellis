// Minion side of an owner-approved terminal command (spec 015 design decision 7; kinds terminal.run and terminal.out).
// Never executes anything itself: the node's own core term.run does (Cedar-checked, sandboxed, recorded there).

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
  /** the node's own core API call (term.run) */
  core: (method: string, params?: unknown) => Promise<unknown>;
  /** sends a fleet message to the overlord: send("terminal.out", payload) */
  send: (kind: string, payload: TerminalOutPayload) => Promise<unknown>;
  /** this node's agent name, passed to term.run as `agent` */
  agentName: string;
  onError: (err: unknown) => void;
}

export interface TerminalHandler {
  /** msg is a fleet message {kind: "terminal.run", payload} or the bare terminal.run payload. */
  handle(msg: unknown): Promise<void>;
}

export function createTerminalHandler(deps: TerminalHandlerDeps): TerminalHandler {
  const seen = new Set<string>();
  return {
    async handle(msg) {
      const m = (msg ?? {}) as Record<string, unknown>;
      if (typeof m["kind"] === "string" && m["kind"] !== "terminal.run") return;
      const p = (m["payload"] && typeof m["payload"] === "object" ? m["payload"] : m) as Partial<TerminalRunPayload>;
      const request_id = p.request_id;
      if (typeof request_id !== "string" || request_id === "") return;
      if (seen.has(request_id)) return; // replay of the same fleet message: a command runs at most once
      seen.add(request_id);
      let out: TerminalOutPayload;
      try {
        const r = (await deps.core("term.run", {
          request_id,
          command: p.command,
          approved_by: p.approved_by,
          agent: deps.agentName,
          timeout_s: p.timeout_s,
        })) as Partial<TerminalOutPayload>;
        out = {
          request_id,
          exit_code: r.exit_code ?? 0,
          output: r.output ?? "",
          truncated: r.truncated ?? false,
          decision: r.decision as TerminalOutPayload["decision"],
        };
        if (r.error) out.error = r.error;
      } catch (err) {
        deps.onError(err);
        const e = err as { code?: string; message?: string };
        out = {
          request_id,
          exit_code: -1,
          output: "",
          truncated: false,
          decision: "stopped",
          error: e.code ?? e.message ?? String(err),
        };
      }
      try {
        await deps.send("terminal.out", out);
      } catch (err) {
        deps.onError(err);
      }
    },
  };
}
