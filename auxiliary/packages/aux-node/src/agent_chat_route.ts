// Agent Chat talks to a machine's own agent. Rides the fleet path the owner's Open app and
// pane_op already use (terminal.run out, terminal.out back, no new fleet kind), as pane_route.ts does:
// {request_id, command:"agent_turn", approved_by, agent_turn:{agent, prompt, session_id}} answered with
// {request_id, agent_turn_result:{text} | {error}}.
// Destructive chat words (mission/src/assist/chat_actions.ts) are never passed
// to a machine's agent, on the self path (the overlord's own minion, n-local) or over the fleet: the confirm card lives in the Overlord
// chat and the mission's chat (assist/api.ts), and only its red button acts.
import { withTaskContext } from "../../mission/src/chat/task_context.ts";
import { chatActionOf } from "../../mission/src/assist/chat_actions.ts";

/** What a machine's chat answers to destructive words instead of passing them to its agent. */
export const NOT_FOR_MACHINE_AGENT =
  "That changes missions or machines for good, so I do not pass it to a machine's agent. Say it in the Overlord chat or the mission's chat: a card there asks you to confirm with a red button.";

export type AgentTurnResult = { text: string } | { error: { code?: string; message?: string } };

export interface AgentTurnReq {
  agent?: string;
  prompt: string;
  session_id: string;
  /** The owner's own words, for memory recall: only on the main machine's own turn (the fleet request stays agent, prompt, session_id). */
  recall_text?: string;
}

export interface AgentTurnRouterDeps {
  /** Every id the main machine answers to. */
  isSelf: (node: string) => boolean | Promise<boolean>;
  /** One turn of the overlord's own default agent (the main machine's agent). */
  local: (req: AgentTurnReq) => Promise<string>;
  /** Sends the turn to a minion over the fleet and resolves with its answer. Throws when the node does not answer. */
  remote: (node: string, req: AgentTurnReq) => Promise<AgentTurnResult>;
  /** The short note of this machine's mission work for a chat turn to the main machine's own agent (default: setSelfTaskContext's). */
  context?: () => Promise<string> | string;
}

// The node's own source of that note, set by fleet.ts (the overlord's own runner) so the router needs no new wiring in wire_ui_overlord.ts.
let selfTaskContext: (() => Promise<string> | string) | null = null;
export function setSelfTaskContext(fn: (() => Promise<string> | string) | null): void {
  selfTaskContext = fn;
}

/** AssistDeps.machineTurn: the main machine locally, every other machine over the fleet. */
export function createAgentTurnRouter(d: AgentTurnRouterDeps): (node: string, text: string, session_id: string, recall_text?: string) => Promise<string> {
  return async (node, text, session_id, recall_text) => {
    // Only words that say what they are about ("the Changi mission", "archived", "agents", "machine"); "delete notes.txt" is the agent's
    if (chatActionOf(text)?.sure) return NOT_FOR_MACHINE_AGENT;
    const req: AgentTurnReq = { prompt: text, session_id };
    if (await d.isSelf(node)) {
      // The owner's words get the fresh note of this machine's mission work in front (never for a watch check, never fatal)
      const note = await Promise.resolve((d.context ?? selfTaskContext)?.()).catch(() => "");
      return d.local({ ...req, prompt: withTaskContext(text, note ?? "", session_id), ...(recall_text ? { recall_text } : {}) });
    }
    const r = await d.remote(node, req);
    if ("error" in r) throw Object.assign(new Error(r.error.message ?? "the agent could not answer"), { code: r.error.code });
    return r.text;
  };
}

/** The fleet carrier of an agent turn; the core validates terminal.run payloads (request_id, command, approved_by). */
export function agentTurnCarrier(requestId: string, req: AgentTurnReq, by = "owner"): Record<string, unknown> {
  return { request_id: requestId, command: "agent_turn", approved_by: `human:${by}`, agent_turn: req };
}

export interface AgentTurnRemoteDeps {
  /** fleet.send({kind:"terminal.run", to, payload}) */
  sendRun: (node: string, payload: Record<string, unknown>) => Promise<unknown>;
  newId?: () => string;
  /** A real agent turn can run tools and wait on approvals, so the wait is long (default 10 minutes). */
  timeoutMs?: number;
  by?: string;
}

/** Overlord side: `remote` for createAgentTurnRouter, and `onOut` for the terminal.out subscription (answers carry agent_turn_result). */
export function createAgentTurnRemote(d: AgentTurnRemoteDeps): {
  remote: (node: string, req: AgentTurnReq) => Promise<AgentTurnResult>;
  onOut: (payload: unknown, from?: string) => boolean;
  dispose: () => void;
} {
  const pending = new Map<string, { node: string; resolve: (r: AgentTurnResult) => void }>();
  let n = 0;
  const newId = d.newId ?? (() => `turn_${Date.now().toString(36)}${(n++).toString(36)}`);
  return {
    remote: (node, req) =>
      new Promise<AgentTurnResult>((resolve, reject) => {
        const id = newId();
        const ms = d.timeoutMs ?? 600_000;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${node} did not answer in ${Math.round(ms / 1000)} s`)); }, ms);
        timer.unref?.();
        pending.set(id, { node, resolve: (r) => { clearTimeout(timer); resolve(r); } });
        Promise.resolve(d.sendRun(node, agentTurnCarrier(id, req, d.by))).catch((err) => {
          clearTimeout(timer);
          pending.delete(id);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
      }),
    onOut(payload, from) {
      const p = payload as { request_id?: unknown; agent_turn_result?: AgentTurnResult } | null;
      if (!p || p.agent_turn_result === undefined) return false;
      const w = typeof p.request_id === "string" ? pending.get(p.request_id) : undefined;
      if (w && (!from || from === w.node)) { pending.delete(p.request_id as string); w.resolve(p.agent_turn_result); }
      return true;
    },
    dispose() { for (const w of pending.values()) w.resolve({ error: { code: "E_UNAVAILABLE", message: "the overlord is shutting down" } }); pending.clear(); },
  };
}
