// Agent turns for the fleet and mission services, over the aux.v1 socket of this same node (card t_479ccc5d).
// Specification references:
// - schema/v1/aux-api.json: agent.list, chat.send, chat.cancel, events.subscribe and the `event` notification
//   (message_end content, turn_end stop_reason, error)
// - specs/009-missions/spec.md: the overlord agent plans (RunTurnFn) and judges; a minion agent runs task turns (AgentsPort)
//
// aux.v1 has no in-process turn call, so the services talk to the local aux API like any other client: chat.send,
// then collect the final message text from the streamed events until turn_end / error.

import net from "node:net";

import { JsonRpcPeer } from "@trellis/aux-sdk";
import type { AgentsPort, TurnOutcome, TurnRequest as FleetTurnRequest } from "../../fleet/src/minion/index.ts";
import type { RunTurnFn } from "../../mission/src/plan/index.ts";

/** The slice of the aux.v1 client the turn runner needs (a JsonRpcPeer in production, a fake in tests). */
export interface AuxRpc {
  call<T = unknown>(method: string, params?: unknown, opts?: { timeoutMs?: number }): Promise<T>;
  onNotification(method: string, cb: (params: unknown) => void): void;
  close?(): void | Promise<void>;
}

interface BusEvent {
  agent?: string;
  session_id?: string;
  turn_id?: string;
  type?: string;
  data?: Record<string, unknown>;
}

export interface AuxTurns {
  /** One turn on `agent`: resolves with the last message text and the stop reason. */
  turn(agent: string, text: string, opts?: { session_id?: string; model?: string }): Promise<TurnOutcome>;
  cancel(agent: string, session_id: string): Promise<void>;
  listAgents(): Promise<string[]>;
  close(): Promise<void>;
}

function blocksText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((b) => (b && typeof b === "object" && typeof (b as { text?: unknown }).text === "string" ? (b as { text: string }).text : ""))
    .join("");
}

/** Connects to the aux socket (unix path or Windows pipe) and subscribes to all agent events. */
export async function connectAuxRpc(socketPath: string): Promise<AuxRpc> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ path: socketPath });
    s.once("error", reject);
    s.once("connect", () => {
      s.removeListener("error", reject);
      resolve(s);
    });
  });
  const peer = new JsonRpcPeer(socket);
  return {
    call: (m, p, o) => peer.call(m, p, o as never),
    onNotification: (m, cb) => peer.onNotification(m, cb as never),
    close: () => {
      socket.destroy();
    },
  };
}

export async function createAuxTurns(rpc: AuxRpc): Promise<AuxTurns> {
  type Waiter = { text: string; final?: boolean; resolve: (o: TurnOutcome) => void; reject: (e: Error) => void };
  const waiters = new Map<string, Waiter>();
  // Events can arrive before chat.send's response is processed: buffer by turn_id until a waiter exists.
  const early = new Map<string, BusEvent[]>();

  const apply = (turn_id: string, w: Waiter, ev: BusEvent): void => {
    if (ev.type === "message_end") {
      const t = blocksText(ev.data?.content);
      if (t) {
        w.text = t;
        w.final = true;
      }
    } else if (ev.type === "message_update" && typeof ev.data?.delta === "string" && !w.final) {
      // Deltas only matter until a message_end arrives; message_end replaces the text.
      w.text += ev.data.delta;
    } else if (ev.type === "turn_end") {
      waiters.delete(turn_id);
      const stop = typeof ev.data?.stop_reason === "string" ? ev.data.stop_reason : "end";
      w.resolve({ stop_reason: stop, text: w.text });
    } else if (ev.type === "error") {
      waiters.delete(turn_id);
      w.reject(new Error(typeof ev.data?.message === "string" ? ev.data.message : "agent turn failed"));
    }
  };

  rpc.onNotification("event", (params) => {
    const ev = params as BusEvent;
    const id = ev.turn_id ?? "";
    if (!id) return;
    const w = waiters.get(id);
    if (w) return apply(id, w, ev);
    const buf = early.get(id) ?? [];
    buf.push(ev);
    early.set(id, buf);
  });
  await rpc.call("events.subscribe", {});

  return {
    async turn(agent, text, opts) {
      const sent = await rpc.call<{ session_id: string; turn_id: string }>("chat.send", {
        agent,
        text,
        ...(opts?.session_id ? { session_id: opts.session_id } : {}),
        ...(opts?.model ? { model: opts.model } : {}),
      });
      return new Promise<TurnOutcome>((resolve, reject) => {
        const w: Waiter = { text: "", resolve, reject };
        waiters.set(sent.turn_id, w);
        const buffered = early.get(sent.turn_id);
        early.delete(sent.turn_id);
        for (const ev of buffered ?? []) {
          if (!waiters.has(sent.turn_id)) break;
          apply(sent.turn_id, w, ev);
        }
      });
    },
    async cancel(agent, session_id) {
      await rpc.call("chat.cancel", { agent, session_id });
    },
    async listAgents() {
      const r = await rpc.call<{ agents?: Array<{ agent: string }> }>("agent.list", {});
      return (r.agents ?? []).map((a) => a.agent);
    },
    async close() {
      await rpc.close?.();
    },
  };
}

/** The overlord planning/judging turn: the configured agent, else one named "overlord", else the first listed. */
export function overlordRunTurn(turns: Pick<AuxTurns, "turn" | "listAgents">, preferred?: string): RunTurnFn {
  return async (req) => {
    const names = await turns.listAgents();
    const agent = (preferred && names.includes(preferred) ? preferred : undefined) ?? (names.includes("overlord") ? "overlord" : names[0]);
    if (!agent) throw new Error("no agent configured on this node to run the mission turn");
    const out = await turns.turn(agent, req.prompt);
    return { text: out.text ?? "", stop_reason: out.stop_reason };
  };
}

/** Minion task turns on the local agents (fleet TaskRunner AgentsPort). */
export function minionAgentsPort(turns: Pick<AuxTurns, "turn" | "cancel" | "listAgents">): AgentsPort {
  return {
    listAgents: async () => (await turns.listAgents()).map((agent) => ({ agent })),
    runTurn: (req: FleetTurnRequest) => turns.turn(req.agent, req.text, { session_id: req.session_id, ...(req.model ? { model: req.model } : {}) }),
    cancelTurn: (agent, session_id) => turns.cancel(agent, session_id),
  };
}
