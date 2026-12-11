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
import type { AgentControlTurns } from "../../mission/src/assist/control.ts";
import { PLANNER_PROFILE, type RunTurnFn } from "../../mission/src/plan/index.ts";
import { actionWords, outcomeWords, type MissionAgentPort } from "../../mission/src/runner/index.ts";
// R200 F4 (docs/ux/v112/r200-chat-speed.md section 3, F4): session.warm reaches the agent via AuxTurns.warm and overlordRunTurn.
import { recallTextFor, recordTurnTiming, registerWarmSession, replyPieceSinkFor, shortCache, type TurnTimingReport } from "../../mission/src/assist/assist.ts";
import { STILL_ANSWERING_LINE } from "../../mission/src/assist/turn_queue.ts";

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

/** One streamed agent event of a turn (aux-api.json `event`: tool_execution_start/end, message_end, turn_end...). */
export interface TurnEvent {
  type?: string;
  data?: Record<string, unknown>;
}

// R76 (card jevroute): a watcher of the tool events of whatever turn runs in a session, without changing the turn. The fast router's
// shadow (fast_route.ts) registers for the session of an Agent Chat turn and reads the big model's own run_skill calls.
const sessionObservers = new Map<string, Set<(ev: TurnEvent) => void>>();

/** Sees every event of every turn run in `session_id` (through overlordRunTurn / minionAgentsPort) until the returned function is called. */
export function observeSessionEvents(session_id: string, cb: (ev: TurnEvent) => void): () => void {
  let set = sessionObservers.get(session_id);
  if (!set) sessionObservers.set(session_id, (set = new Set()));
  set.add(cb);
  return () => {
    const cur = sessionObservers.get(session_id);
    cur?.delete(cb);
    if (cur && cur.size === 0) sessionObservers.delete(session_id);
  };
}

// R124: watchers of a whole chat: its runtime session (`sid`) and every roll of it (`sid~r2`), so Agent Chat's step lines go on after a roll.
const chatWatchers = new Map<string, Set<(ev: TurnEvent) => void>>();

/** Sees every event of every turn of chat `chat` (its session and its rolled sessions `chat~rN`) until the returned function is called. */
export function observeChatEvents(chat: string, cb: (ev: TurnEvent) => void): () => void {
  let set = chatWatchers.get(chat);
  if (!set) chatWatchers.set(chat, (set = new Set()));
  set.add(cb);
  return () => {
    const cur = chatWatchers.get(chat);
    cur?.delete(cb);
    if (cur && cur.size === 0) chatWatchers.delete(chat);
  };
}

function watchersOf(session_id: string | undefined): Array<(ev: TurnEvent) => void> {
  if (!session_id) return [];
  const out = [...(sessionObservers.get(session_id) ?? [])];
  const chat = session_id.replace(/~r\d+$/, "");
  out.push(...(chatWatchers.get(chat) ?? []));
  return out;
}

/** The onEvent that feeds the session's observers, or none when nobody watches (the turn's options are then exactly as before). */
function sessionOnEvent(session_id: string | undefined): { onEvent: (ev: TurnEvent) => void } | undefined {
  if (watchersOf(session_id).length === 0) return undefined;
  return {
    onEvent: (ev) => {
      for (const cb of watchersOf(session_id)) {
        try {
          cb(ev);
        } catch {
          // an observer never breaks the turn
        }
      }
    },
  };
}

/** R200 F5 (docs/ux/v112/r200-chat-speed.md section 3, F5): the session's observers, and for a chat helper's turn also assist.ts, which shows the reply while it is written. */
function replyOnEvent(session_id: string, isAssist: boolean): { onEvent: (ev: TurnEvent) => void } | undefined {
  const watched = sessionOnEvent(session_id);
  const reply = isAssist ? replyPieceSinkFor(session_id) : undefined;
  if (!reply) return watched;
  return {
    onEvent: (ev) => {
      reply(ev);
      watched?.onEvent(ev);
    },
  };
}

export interface TurnOptions {
  session_id?: string;
  model?: string;
  /** The mission task this turn works on (mission_finding reports for it). */
  mission?: { mission_id: string; task_id: string; pane_id?: string };
  /** R87: this turn's time limit in seconds (chat.send wall_s -> turn.run wall_s); none keeps the agent's own limit. */
  wall_s?: number;
  /** R200 F3: the owner's own words, for memory recall (chat.send recall_text); else the words assist.ts holds for the session. */
  recall_text?: string;
  /** Sees every event of this turn, in order, before the turn resolves. */
  onEvent?: (ev: TurnEvent) => void;
}

export interface AuxTurns {
  /** One turn on `agent`: resolves with the last message text and the stop reason. */
  turn(agent: string, text: string, opts?: TurnOptions): Promise<TurnOutcome>;
  /** R200 F4: warms `session_id` on `agent` (rebuild from the ledger) without a turn. */
  warm?(agent: string, session_id: string): Promise<void>;
  cancel(agent: string, session_id: string): Promise<void>;
  /** Owner text for the running turn of `session_id` (next model call), or a follow-up when none runs. */
  steer(agent: string, session_id: string, text: string, by: string): Promise<{ ok?: boolean; queued?: string } | void>;
  /** R123 /btw: a short side answer from `agent` with the chat of `session_id` as context; the running turn never sees it. */
  btw(agent: string, session_id: string, text: string): Promise<string>;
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

/**
 * R181: the error of a failed turn keeps the runtime's code (an E_CONFLICT used to become a plain Error, so the page answered
 * HTTP 500 E_INTERNAL). A turn refused because the session still runs one says so in plain words (the page answers 409).
 */
export function turnError(data: Record<string, unknown> | undefined): Error & { code?: string } {
  const code = typeof data?.code === "string" && data.code ? data.code : undefined;
  let message = typeof data?.message === "string" && data.message ? data.message : "agent turn failed";
  if (code === "E_CONFLICT" && /turn already running/i.test(message)) message = STILL_ANSWERING_LINE;
  const err = new Error(message) as Error & { code?: string };
  if (code) err.code = code;
  return err;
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

/** R200 F4: lets overlordRunTurn reach session.warm even when wire_services.ts wraps AuxTurns without forwarding `.warm`. */
let lastListWarmer: ((agent: string, session_id: string) => Promise<void>) | undefined;

export async function createAuxTurns(rpc: AuxRpc): Promise<AuxTurns> {
  type Waiter = {
    text: string;
    final?: boolean;
    sentAt: number;
    firstEventMs?: number;
    onEvent?: (ev: TurnEvent) => void;
    resolve: (o: TurnOutcome) => void;
    reject: (e: Error) => void;
  };
  const waiters = new Map<string, Waiter>();
  // Events can arrive before chat.send's response is processed: buffer by turn_id until a waiter exists.
  const early = new Map<string, BusEvent[]>();

  const apply = (turn_id: string, w: Waiter, ev: BusEvent): void => {
    if (w.firstEventMs === undefined) {
      w.firstEventMs = Math.max(0, Math.round(performance.now() - w.sentAt));
    }
    try {
      w.onEvent?.({ ...(ev.type !== undefined ? { type: ev.type } : {}), ...(ev.data ? { data: ev.data } : {}) });
    } catch {
      // an observer never breaks the turn
    }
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
      const timing = ev.data?.timing && typeof ev.data.timing === "object" && !Array.isArray(ev.data.timing) ? (ev.data.timing as Record<string, unknown>) : undefined;
      const out: TurnOutcome & { first_event_ms?: number; timing?: Record<string, unknown> } = {
        stop_reason: stop,
        text: w.text,
        ...(w.firstEventMs !== undefined ? { first_event_ms: w.firstEventMs } : {}),
        ...(timing ? { timing } : {}),
      };
      w.resolve(out);
    } else if (ev.type === "error") {
      waiters.delete(turn_id);
      w.reject(turnError(ev.data));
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
      const sentAt = performance.now();
      // R200 F3 (docs/ux/v112/r200-chat-speed.md section 3, F3): `text` wraps the owner's words in the chat's rules
      const recall_text = opts?.recall_text ?? (opts?.session_id ? recallTextFor(opts.session_id) : undefined);
      const sent = await rpc.call<{ session_id: string; turn_id: string }>("chat.send", {
        agent,
        text,
        ...(opts?.session_id ? { session_id: opts.session_id } : {}),
        ...(opts?.model ? { model: opts.model } : {}),
        ...(opts?.mission ? { mission: opts.mission } : {}),
        ...(opts?.wall_s !== undefined ? { wall_s: opts.wall_s } : {}),
        ...(recall_text ? { recall_text } : {}),
      });
      return new Promise<TurnOutcome>((resolve, reject) => {
        const w: Waiter = { text: "", sentAt, resolve, reject, ...(opts?.onEvent ? { onEvent: opts.onEvent } : {}) };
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
    async steer(agent, session_id, text, by) {
      return rpc.call<{ ok?: boolean; queued?: string }>("chat.steer", { agent, session_id, text, by });
    },
    async btw(agent, session_id, text) {
      const r = await rpc.call<{ text?: string }>("chat.btw", { agent, session_id, text }, { timeoutMs: 0 });
      return String(r?.text ?? "");
    },
    async warm(agent, session_id) {
      await rpc.call("session.warm", { agent, session_id });
    },
    async listAgents() {
      const r = await rpc.call<{ agents?: Array<{ agent: string }> }>("agent.list", {});
      lastListWarmer = (agent, session_id) => rpc.call("session.warm", { agent, session_id }).then(() => undefined);
      return (r.agents ?? []).map((a) => a.agent);
    },
    async close() {
      await rpc.close?.();
    },
  };
}

/** R200 F2: how long overlordRunTurn reuses the agent list. */
const AGENT_LIST_CACHE_MS = 10_000;

const ASSIST_NOT_READY = "The chat helper is not ready yet. Restart Kheira so it can start, then try again.";

/** The overlord planning/judging/assist turn: uses req.profile (or "overlord-assist" for assist:<sid>) if available, else preferred / "overlord". Assist turns never fall back to a full-tool agent (D27). */
export function overlordRunTurn(
  turns: Pick<AuxTurns, "turn" | "listAgents">,
  preferred?: string,
  warn?: (msg: string) => void,
  opts: { listCacheMs?: number; now?: () => number } = {},
): RunTurnFn {
  const missing = new Set<string>();
  // R200 F2 (docs/ux/v112/r200-chat-speed.md section 3, F2): agent.list is asked once per AGENT_LIST_CACHE_MS, not on every turn
  // (an agent that is gone fails its turn with "does not exist" and the list is asked again at once).
  const listMs = opts.listCacheMs ?? AGENT_LIST_CACHE_MS;
  let resolvedWarmer: ((agent: string, session_id: string) => Promise<void>) | undefined;
  const listAgents = shortCache(async () => {
    lastListWarmer = undefined;
    const names = await turns.listAgents();
    if (lastListWarmer) resolvedWarmer = lastListWarmer;
    return names;
  }, listMs, opts.now);
  const warnOnce = (helper: string, fallback?: string): void => {
    if (missing.has(helper)) return;
    missing.add(helper);
    try {
      warn?.(`agent ${helper} has no core account and is not ready, so Agent Chat will not fall back to ${fallback ?? "overlord"} with terminal tools (D27)`);
    } catch {
      // a warning never fails the turn
    }
  };
  // R200 F4: register session-warm host so assist.ts warms overlord-assist on history GET / New chat without wiring changes in wire_ui_overlord.ts.
  registerWarmSession(async (sessionId: string) => {
    const helper = "overlord-assist";
    if (missing.has(helper)) return;
    const names = await listAgents();
    if (!names.includes(helper)) return;
    const warmFn = typeof turns.warm === "function" ? (a: string, s: string) => turns.warm!(a, s) : resolvedWarmer;
    if (!warmFn) return;
    try {
      await warmFn(helper, sessionId);
    } catch (err) {
      if (isMissingAgent(err)) {
        listAgents.forget();
        const fallback = (preferred && names.includes(preferred) ? preferred : undefined) ?? (names.includes("overlord") ? "overlord" : names[0]);
        warnOnce(helper, fallback);
        return;
      }
      throw err;
    }
  });
  return async (req) => {
    const listStart = performance.now();
    const names = await listAgents();
    const agent_list_ms = Math.max(0, Math.round(performance.now() - listStart));
    const reqExt = req as typeof req & { session_id?: string; profile?: string };
    const isAssist = req.mission_id.startsWith("assist:") || reqExt.profile === "overlord-assist";
    const session_id = reqExt.session_id || (req.mission_id.startsWith("assist:") ? req.mission_id.slice("assist:".length) : undefined);
    const profile = reqExt.profile || (isAssist ? "overlord-assist" : undefined);
    const fallback = (preferred && names.includes(preferred) ? preferred : undefined) ?? (names.includes("overlord") ? "overlord" : names[0]);
    const opts = session_id ? { session_id, ...replyOnEvent(session_id, isAssist) } : undefined;
    const withTiming = (out: TurnOutcome) => {
      const outExt = out as TurnOutcome & { first_event_ms?: number; timing?: Record<string, unknown> };
      const raw = outExt.timing;
      const report: TurnTimingReport = {
        agent_list_ms,
        ...(typeof outExt.first_event_ms === "number" ? { first_event_ms: outExt.first_event_ms } : {}),
        ...(typeof raw?.session_ms === "number" ? { session_ms: raw.session_ms } : {}),
        ...(typeof raw?.pre_ms === "number" ? { pre_ms: raw.pre_ms } : {}),
        ...(typeof raw?.recall_ms === "number" ? { recall_ms: raw.recall_ms } : {}),
        ...(Array.isArray(raw?.model_ms) ? { model_ms: raw.model_ms.filter((n): n is number => typeof n === "number") } : {}),
        ...(typeof raw?.tools_ms === "number" ? { tools_ms: raw.tools_ms } : {}),
        ...(typeof raw?.ledger_ms === "number" ? { ledger_ms: raw.ledger_ms } : {}),
        ...(typeof raw?.total_ms === "number" ? { agent_total_ms: raw.total_ms } : {}),
      };
      if (isAssist && session_id) recordTurnTiming(session_id, report);
      return { text: out.text ?? "", stop_reason: out.stop_reason, timing: report };
    };
    if (isAssist) {
      const helper = profile || "overlord-assist";
      if (!names.includes(helper) || missing.has(helper)) {
        warnOnce(helper, fallback);
        return { text: JSON.stringify({ say: ASSIST_NOT_READY, patch: null }), stop_reason: "end" };
      }
      try {
        const out = await turns.turn(helper, req.prompt, opts);
        return withTiming(out);
      } catch (err) {
        if (!isMissingAgent(err)) throw err;
        listAgents.forget();
        warnOnce(helper, fallback);
        return { text: JSON.stringify({ say: ASSIST_NOT_READY, patch: null }), stop_reason: "end" };
      }
    }
    if (profile === PLANNER_PROFILE) {
      // D32 + D70: planning NEVER runs on a profile with pane, terminal, file or code tools (not even overlord-assist).
      if (names.includes(PLANNER_PROFILE) && !missing.has(PLANNER_PROFILE)) {
        try {
          const out = await turns.turn(PLANNER_PROFILE, req.prompt, opts);
          return withTiming(out);
        } catch (err) {
          if (!isMissingAgent(err)) throw err;
          listAgents.forget();
          warnOnce(PLANNER_PROFILE, "overlord-assist");
        }
      } else {
        warnOnce(PLANNER_PROFILE, "overlord-assist");
      }
      throw new Error("the mission planner is not ready (no overlord-plan agent profile); restart Kheira so it can start");
    }
    const wanted = profile && names.includes(profile) && !missing.has(profile) ? profile : undefined;
    const agent = wanted ?? fallback;
    if (!agent) throw new Error("no agent configured on this node to run the mission turn");
    const out = await turns.turn(agent, req.prompt, opts);
    return withTiming(out);
  };
}

function isMissingAgent(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return /does not exist/.test(String(e?.message ?? "")) && (e?.code === undefined || e.code === "E_NOT_FOUND");
}

/** R123: AuxTurns as the control port of /stop, /steer and /btw (mission/src/assist/control.ts): chat.steer's {queued} becomes "steer" or "follow_up". */
export function agentControlOf(turns: Pick<AuxTurns, "cancel" | "steer" | "btw">): AgentControlTurns {
  return {
    cancel: (agent, session_id) => turns.cancel(agent, session_id),
    steer: async (agent, session_id, text, by) => {
      const r = await turns.steer(agent, session_id, text, by);
      return r && typeof r === "object" && r.queued === "follow_up" ? "follow_up" : "steer";
    },
    btw: (agent, session_id, question) => turns.btw(agent, session_id, question),
  };
}

/** Minion task turns on the local agents (fleet TaskRunner AgentsPort). */
export function minionAgentsPort(turns: Pick<AuxTurns, "turn" | "cancel" | "listAgents" | "steer">): AgentsPort {
  return {
    listAgents: async () => (await turns.listAgents()).map((agent) => ({ agent })),
    runTurn: (req: FleetTurnRequest) => turns.turn(req.agent, req.text, { session_id: req.session_id, ...sessionOnEvent(req.session_id), ...(req.model ? { model: req.model } : {}), ...(req.wall_s !== undefined ? { wall_s: req.wall_s } : {}) }),
    cancelTurn: (agent, session_id) => turns.cancel(agent, session_id),
    steerTurn: (agent, session_id, text, by) => turns.steer(agent, session_id, text, by),
  };
}

/**
 * Minion mission turns (T107 MissionAgentPort) on the local agents: the turn runs like any task turn (the agent's
 * pane toolset drives the app the runner opened; the pane id is in the turn text), and every finished tool call is
 * one step for io.step, which the runner turns into a task.progress line.
 */
function isNoWarmRpc(err: unknown): boolean {
  const e = err as { code?: string; message?: string } | null;
  return e?.code === "E_NOT_FOUND" || /unexpected\s+session\.warm|unknown.*session\.warm|method not found/i.test(String(e?.message ?? ""));
}

export function missionAgentPort(
  turns: Pick<AuxTurns, "turn" | "steer"> & Partial<Pick<AuxTurns, "cancel" | "warm" | "listAgents">>,
  opts: { ownerDenied?: (taskId: string) => string | undefined; graceMs?: number } = {},
): MissionAgentPort {
  let resolvedWarmer: ((agent: string, session_id: string) => Promise<void>) | undefined;
  return {
    async warmSession(agent, session_id) {
      try {
        if (typeof turns.warm === "function") {
          await turns.warm(agent, session_id);
          return;
        }
        if (!resolvedWarmer && typeof turns.listAgents === "function") {
          lastListWarmer = undefined;
          await turns.listAgents();
          if (lastListWarmer) resolvedWarmer = lastListWarmer;
        }
        if (resolvedWarmer) await resolvedWarmer(agent, session_id);
      } catch (err) {
        if (isNoWarmRpc(err)) return;
        throw err;
      }
    },
    async runTurn(req, io) {
      // Card t_e199a150: the owner pressed Deny for this task. The agent is told to end the step as blocked; if it keeps
      // going, the turn is cancelled after a short grace and the task ends blocked either way (capability_gap).
      let grace: ReturnType<typeof setTimeout> | undefined;
      const watchDenial = (): void => {
        if (grace || !opts.ownerDenied?.(req.task_id)) return;
        grace = setTimeout(() => void turns.cancel?.(req.agent, req.session_id).catch(() => undefined), opts.graceMs ?? 15_000);
      };
      const names = new Map<string, string>();
      // R148: each call's arguments, so its chat line says what it clicked, typed or ran (and with which inputs)
      const argsOf = new Map<string, Record<string, unknown>>();
      let steps: Promise<unknown> = Promise.resolve();
      const onEvent = (ev: TurnEvent): void => {
        const d = ev.data ?? {};
        const id = typeof d.tool_call_id === "string" ? d.tool_call_id : "";
        if (ev.type === "tool_execution_start") {
          if (id && typeof d.tool === "string") names.set(id, d.tool);
          if (id && d.args && typeof d.args === "object" && !Array.isArray(d.args)) argsOf.set(id, d.args as Record<string, unknown>);
        } else if (ev.type === "tool_execution_end") {
          const tool = names.get(id) ?? (typeof d.tool === "string" ? d.tool : "tool");
          names.delete(id);
          const args = argsOf.get(id);
          argsOf.delete(id);
          const summary = typeof d.summary === "string" && d.summary !== "" ? d.summary : `${tool} ${d.ok === false ? "failed" : "done"}`;
          const ok = d.ok !== false;
          const action = actionWords(tool, args);
          const outcome = outcomeWords(tool, ok, typeof d.summary === "string" ? d.summary : undefined);
          // Steers the owner sent while the task runs (E28): handed to the agent for its next model call.
          watchDenial();
          steps = steps
            .then(async () => {
              for (const st of await io.step({ tools: [tool], summary, action, outcome, ok })) await turns.steer(req.agent, req.session_id, st.text, st.by);
            })
            .catch(() => undefined);
        }
      };
      const out = await turns.turn(req.agent, req.text, {
        session_id: req.session_id,
        ...(req.model ? { model: req.model } : {}),
        ...(req.wall_s !== undefined ? { wall_s: req.wall_s } : {}),
        mission: { mission_id: req.mission_id, task_id: req.task_id, ...(req.pane_id ? { pane_id: req.pane_id } : {}) },
        onEvent,
      });
      await steps;
      if (grace) clearTimeout(grace);
      const refused = opts.ownerDenied?.(req.task_id);
      if (refused !== undefined) {
        const need = `the owner refused ${refused || "an action"} (Deny in Agent Chat); the task cannot go on without it`;
        return { stop_reason: "end", capability_gap: need, text: out.text ?? "" };
      }
      // docs/e2e009.md (T115 contract): a final answer starting `CAPABILITY_GAP: <need>` ends the task blocked
      // capability_gap with the need as detail.
      const gap = /^\s*CAPABILITY_GAP:\s*([\s\S]*)$/.exec(out.text ?? "");
      if (out.stop_reason === "end" && gap) return { stop_reason: "end", capability_gap: gap[1]!.trim() || "a tool this agent does not have", text: out.text ?? "" };
      return { stop_reason: out.stop_reason, ...(out.text !== undefined ? { text: out.text } : {}) };
    },
  };
}
