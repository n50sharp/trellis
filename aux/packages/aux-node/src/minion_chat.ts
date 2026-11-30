// Card t_d3f3a87c (R49): minion side of Agent Chat's agent_turn (see agent_chat_route.ts). Runs the prompt through this
// machine's own turn runner (its default agent, with its tools, rules and approvals), keeping one session per chat
// so follow-ups have context. Answers terminal.out with agent_turn_result.
import { cleanReply } from "../../agent-runtime/src/reply_clean.ts";
import type { AgentTurnResult } from "./agent_chat_route.ts";

export interface AgentTurnMinionDeps {
  /** This machine's own turn runner: runs `prompt` as the named agent (default agent when absent) in `session_id`. */
  runTurn: (req: { agent: string | undefined; prompt: string; session_id: string }) => Promise<string>;
  send: (kind: string, payload: Record<string, unknown>) => Promise<unknown>;
  onError: (err: unknown) => void;
}

export function createAgentTurnMinion(d: AgentTurnMinionDeps): { handles(payload: unknown): boolean; handle(payload: unknown): Promise<void> } {
  const seen = new Set<string>();
  const obj = (v: unknown): Record<string, unknown> | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null);
  return {
    handles: (payload) => obj(obj(payload)?.agent_turn) !== null,
    async handle(payload) {
      const p = obj(payload);
      const t = obj(p?.agent_turn);
      if (!p || !t || typeof p.request_id !== "string" || !p.request_id || seen.has(p.request_id)) return; // a redelivered request runs once
      seen.add(p.request_id);
      const reply = (agent_turn_result: AgentTurnResult) => {
        const err = "error" in agent_turn_result ? agent_turn_result.error : undefined;
        return d.send("terminal.out", { request_id: p.request_id, exit_code: err ? 1 : 0, output: "", truncated: false, decision: err ? "stopped" : "permit", ...(err?.message ? { error: err.message } : {}), agent_turn_result }).catch(d.onError);
      };
      if (typeof t.prompt !== "string" || !t.prompt.trim() || typeof t.session_id !== "string" || !t.session_id) {
        return void (await reply({ error: { code: "E_BAD_REQUEST", message: "agent_turn needs prompt and session_id" } }));
      }
      try {
        const text = await d.runTurn({ agent: typeof t.agent === "string" && t.agent ? t.agent : undefined, prompt: t.prompt, session_id: t.session_id });
        await reply({ text: cleanReply(text) }); // D44
      } catch (e) {
        await reply({ error: { code: "E_INTERNAL", message: (e as Error)?.message ?? String(e) } });
      }
    },
  };
}
