// aux.v1 local JSON-RPC 2.0 server (agents, chat, sessions, models, events).
// Specification references:
// - docs/spec/03-architecture.md section 5.1 A1 (Local API and event stream)
// - schema/v1/aux-api.json (aux.v1 transport, methods, event notifications)
// - docs/spec/05-design.md section 5.1 (Shared error enum in error.data.code)

import fs from "node:fs";
import net from "node:net";
import path from "node:path";

import { CoreError, JsonRpcPeer, generateUuidV7 } from "@trellis/aux-sdk";
import type { CoreClient } from "@trellis/aux-sdk";

import { AgentManager } from "./agents.ts";
import type { AgentSignal, BusEventPayload } from "./agents.ts";
import { nodeBackground } from "./background.ts";
import {
  loadAgentProfile,
  loadAuxConfig,
  loadContextConfig,
  loadModelsCatalog,
  resolveAuxConfigDir,
  rewriteAgentModel,
  validateAgentName,
} from "./config.ts";
import { registerHandoverJobs, type HandoverClock } from "./handover.ts";
import { CronService } from "./cron.ts";
import { PassthroughService, type AgentDirs } from "./passthrough.ts";
import type { SchedulerClock } from "../../scheduler/src/index.ts";
import { coreAppendFn, coreReadFn, MemoryService, resolveAuxStateDir } from "./memory.ts";
import type { MemLog } from "./memory.ts";
import { loadRules } from "../../agent-runtime/src/default_rules.ts";
import { writeLogLine } from "./node.ts";
import { nodeContextMeter, type ContextMeter } from "../../mission/src/web/context_meter.ts";
import { getSessionHistory, listSessions } from "./sessions.ts";

export const DEFAULT_LINUX_AUX_SOCKET = "/run/trellis/auxiliary/aux.sock";
export const DEFAULT_WINDOWS_AUX_PIPE = "\\\\.\\pipe\\trellis-aux";

const WINDOWS_PIPE_RE = /^\\\\[.?]\\pipe\\[^\\]+/;

export function resolveAuxSocketPath(override?: string): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;

  const fromEnv = process.env.TRELLIS_AUX_SOCKET?.trim();
  if (fromEnv) return fromEnv;

  if (process.platform === "win32") {
    return DEFAULT_WINDOWS_AUX_PIPE;
  }
  return DEFAULT_LINUX_AUX_SOCKET;
}

function isWindowsPipe(p: string): boolean {
  return WINDOWS_PIPE_RE.test(p);
}

function asObj(params: unknown): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params === "object" && !Array.isArray(params)) {
    return params as Record<string, unknown>;
  }
  throw new CoreError({
    code: "E_BAD_REQUEST",
    message: "params must be a JSON object",
  });
}

function requireString(obj: Record<string, unknown>, key: string, allowEmpty = false): string {
  const v = obj[key];
  if (typeof v !== "string" || (!allowEmpty && v.trim().length === 0)) {
    throw new CoreError({
      code: "E_BAD_REQUEST",
      message: `${key} must be a non-empty string`,
    });
  }
  return v;
}

function optionalString(obj: Record<string, unknown>, key: string): string | undefined {
  const v = obj[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") {
    throw new CoreError({
      code: "E_BAD_REQUEST",
      message: `${key} must be a string`,
    });
  }
  return v.trim().length > 0 ? v : undefined;
}

/** The longest turn time limit chat.send accepts from a caller (60 minutes, the mission task maximum). */
export const MAX_TURN_WALL_S = 3600;

/** A caller's wall_s for one turn: a positive number of seconds, at most MAX_TURN_WALL_S; anything else is ignored. */
export function turnWallSeconds(v: unknown): number | undefined {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return undefined;
  return Math.min(Math.floor(v) || 1, MAX_TURN_WALL_S);
}

/** The aux.v1 turn.run params for one chat.send turn (wall_s only when the caller gave a valid one). */
export function chatTurnParams(a: {
  session_id: string;
  turn_id: string;
  text: string;
  model?: string;
  mission?: { mission_id: string; task_id: string; pane_id?: string };
  wall_s?: number;
  recall_text?: string;
}): Record<string, unknown> {
  const params: Record<string, unknown> = { session_id: a.session_id, turn_id: a.turn_id, text: a.text };
  if (a.model !== undefined) params.model = a.model;
  if (a.mission) params.mission = a.mission;
  if (a.wall_s !== undefined) params.wall_s = a.wall_s;
  // The owner's own words, for the turn's memory recall
  if (a.recall_text !== undefined) params.recall_text = a.recall_text;
  return params;
}

interface SubscriptionFilter {
  agent?: string;
  session_id?: string;
}

interface ClientSession {
  peer: JsonRpcPeer;
  subscriptions: SubscriptionFilter[];
}

interface ActiveTurn {
  agent: string;
  session_id: string;
  turn_id: string;
  caller: ClientSession | null;
  finished: boolean;
}

export interface AuxApiServerOptions {
  core: CoreClient;
  socketPath?: string;
  configDir?: string;
  stateDir?: string;
  agentHomesDir?: string;
  agentWorkspacesDir?: string;
  resolveAgentDirs?: (agentId: string) => Promise<AgentDirs> | AgentDirs;
  agentEntrypoint?: string;
  busAttachTimeoutMs?: number;
  helloTimeoutMs?: number;
  memoryPollMs?: number;
  schedulerClock?: SchedulerClock;
  handoverClock?: HandoverClock;
  handoverEverySeconds?: number;
  log?: MemLog;
  /**
   * Extra aux.v1 methods served on every client connection (fleet.tasks.*, mission.* from wire_services.ts).
   * Read per connection, so the holder may be filled after the server starts (the services need its socket path).
   * Built-in methods win on a name clash.
   */
  extraHandlers?: { handlers: Record<string, (params: unknown) => Promise<unknown>> };
  /** Agent bus methods from the node services (agents.ts BUS_EXTENSION_METHODS), filled after they start. */
  busExtensions?: { handlers: Record<string, (agent: string, params: unknown) => Promise<unknown>> };
  /** The node's ONE context meter (default: nodeContextMeter()); fed from the runtimes' context_usage events. */
  contextMeter?: ContextMeter;
}

export interface AuxApiServerHandle {
  readonly socketPath: string;
  readonly configDir: string;
  readonly stateDir: string;
  /** The context meter this server feeds (the overlord routes and the minion page read the same one). */
  readonly contextMeter: ContextMeter;
  close(): Promise<void>;
}

export async function startAuxApiServer(opts: AuxApiServerOptions): Promise<AuxApiServerHandle> {
  const socketPath = resolveAuxSocketPath(opts.socketPath);
  const configDir = resolveAuxConfigDir(opts.configDir);
  const stateDir = resolveAuxStateDir(opts.stateDir);
  const auxCfg = loadAuxConfig(configDir);
  const ctxCfg = loadContextConfig(configDir);
  const memLog: MemLog =
    opts.log ?? ((level, msg, fields) => writeLogLine({ ...(fields ?? {}), level, msg }));

  const clients = new Set<ClientSession>();
  const activeTurns = new Map<string, ActiveTurn>();
  let agents!: AgentManager;
  let cron!: CronService;

  const memory = await MemoryService.open({
    stateDir,
    embedder: auxCfg.memory.embedder,
    read: coreReadFn(opts.core),
    append: coreAppendFn(opts.core),
    pollMs: opts.memoryPollMs,
    // R206/M5b: poll every 1 s only while a chat turn or a background job runs; an idle agent process does not count (15 s poll)
    isActive: () => activeTurns.size > 0 || nodeBackground().gate.held,
    log: memLog,
  });

  const contextMeter = opts.contextMeter ?? nodeContextMeter();
  const dispatchBusEvent = (ev: BusEventPayload): void => {
    contextMeter.feed(ev); // D5: every runtime report after a model call lands in the node's meter
    cron?.handleBusEvent(ev);
    const targets = new Set<ClientSession>();
    const activeTurn = ev.turn_id ? activeTurns.get(ev.turn_id) : undefined;

    if (activeTurn && activeTurn.caller && !activeTurn.caller.peer.isClosed) {
      targets.add(activeTurn.caller);
    }

    for (const client of clients) {
      if (client.peer.isClosed) continue;
      for (const sub of client.subscriptions) {
        if (sub.agent && sub.agent !== ev.agent) continue;
        if (sub.session_id && sub.session_id !== ev.session_id) continue;
        targets.add(client);
        break;
      }
    }

    for (const target of targets) {
      target.peer.notify("event", ev);
    }

    if (activeTurn && (ev.type === "turn_end" || ev.type === "error")) {
      activeTurn.finished = true;
      activeTurns.delete(ev.turn_id);
    }
  };

  agents = new AgentManager({
    core: opts.core,
    configDir,
    memory,
    agentEntrypoint: opts.agentEntrypoint,
    busAttachTimeoutMs: opts.busAttachTimeoutMs,
    helloTimeoutMs: opts.helloTimeoutMs,
    onBusEvent: dispatchBusEvent,
    rules: () => loadRules(stateDir),
    ...(opts.busExtensions ? { busExtensions: opts.busExtensions } : {}),
    onAgentStopped: (agent) => {
      for (const [turnId, turn] of activeTurns) {
        if (turn.agent === agent && !turn.finished) {
          dispatchBusEvent({
            agent: turn.agent,
            session_id: turn.session_id,
            turn_id: turnId,
            type: "error",
            data: {
              code: "E_UNAVAILABLE",
              message: `agent "${agent}" bus closed while turn was running`,
              hint: "send another message to restart the agent",
            },
          });
        }
      }
    },
  });

  // Before the first model call the meter asks a runtime for its default model's budget and window (used 0).
  contextMeter.setDefault(async () => {
    const running = agents.listRunningEntries();
    let entry = running.find((r) => r.agent === "overlord") ?? running[0];
    if (!entry && loadAgentProfile(configDir, "overlord")) {
      await agents.startAgent("overlord");
      entry = agents.listRunningEntries().find((r) => r.agent === "overlord");
    }
    if (!entry) return null;
    const u = await entry.peer.call<{ used?: number; budget?: number; window?: number; model?: string }>("context.usage", {});
    return typeof u?.budget === "number" && typeof u.window === "number" && typeof u.model === "string"
      ? { used: typeof u.used === "number" ? u.used : 0, budget: u.budget, window: u.window, model: u.model }
      : null;
  });

  cron = new CronService({
    core: opts.core,
    memory,
    agents,
    configDir,
    stateDir,
    clock: opts.schedulerClock ?? opts.handoverClock,
    log: memLog,
  });

  const passthrough = new PassthroughService({
    core: opts.core,
    agents,
    agentHomesDir: opts.agentHomesDir,
    agentWorkspacesDir: opts.agentWorkspacesDir,
    resolveAgentDirs: opts.resolveAgentDirs,
  });

  if (!isWindowsPipe(socketPath)) {
    const dir = path.dirname(socketPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      fs.chmodSync(dir, 0o700);
    }
    try {
      const st = fs.lstatSync(socketPath);
      if (st.isSocket()) {
        fs.unlinkSync(socketPath);
      }
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
        throw err;
      }
    }
  }

  const registerClientHandlers = (client: ClientSession): void => {
    const { peer } = client;

    peer.handle("agent.list", async () => {
      const list = await agents.listAgents();
      return { agents: list };
    });

    peer.handle("agent.start", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      return agents.startAgent(agent);
    });

    peer.handle("agent.signal", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      const signal = requireString(p, "signal") as AgentSignal;
      return agents.signalAgent(agent, signal);
    });

    peer.handle("chat.send", async (rawParams, ctx) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      validateAgentName(agent);
      const text = requireString(p, "text", true);
      const model = optionalString(p, "model");
      const recall_text = optionalString(p, "recall_text");
      const session_id = optionalString(p, "session_id") ?? generateUuidV7();
      const turn_id = generateUuidV7();
      // A mission task asks for a longer turn (about 10 minutes per step); plain chat sends none.
      const wall_s = turnWallSeconds(p["wall_s"]);
      // A mission task turn: the node (fleet mission runner), never the model, says which task it works on.
      const missionP = p["mission"];
      const mission =
        missionP && typeof missionP === "object" && typeof (missionP as Record<string, unknown>).mission_id === "string" && typeof (missionP as Record<string, unknown>).task_id === "string"
          ? {
              mission_id: (missionP as Record<string, string>).mission_id!,
              task_id: (missionP as Record<string, string>).task_id!,
              ...(typeof (missionP as Record<string, unknown>).pane_id === "string" ? { pane_id: (missionP as Record<string, string>).pane_id! } : {}),
            }
          : undefined;

      await agents.checkStopStatus(agent);
      await agents.startAgent(agent);

      const running = agents.getRunningEntry(agent);
      if (!running) {
        throw new CoreError({
          code: "E_UNAVAILABLE",
          message: `agent "${agent}" is not running`,
          retryable: true,
        });
      }

      const activeTurn: ActiveTurn = {
        agent,
        session_id,
        turn_id,
        caller: client,
        finished: false,
      };
      activeTurns.set(turn_id, activeTurn);
      memory.kick(); // the turn start syncs once at once, so this message and the last reply are in recall (the 1 s poll follows)

      ctx.afterResponse(() => {
        const turnParams = chatTurnParams({ session_id, turn_id, text, ...(model !== undefined ? { model } : {}), ...(mission ? { mission } : {}), ...(wall_s !== undefined ? { wall_s } : {}), ...(recall_text !== undefined ? { recall_text } : {}) });
        running.peer
          .call<Record<string, unknown>>("turn.run", turnParams, { timeoutMs: 0 })
          .then(
            (res) => {
              if (!activeTurn.finished) {
                dispatchBusEvent({
                  agent,
                  session_id,
                  turn_id,
                  type: "turn_end",
                  data: res && typeof res === "object" ? res : {},
                });
              }
            },
            (err: unknown) => {
              if (!activeTurn.finished) {
                const code = err instanceof CoreError ? err.code : "E_INTERNAL";
                const message = err instanceof Error ? err.message : String(err);
                dispatchBusEvent({
                  agent,
                  session_id,
                  turn_id,
                  type: "error",
                  data: { code, message, hint: "" },
                });
              }
            },
          );
      });

      return { session_id, turn_id };
    });

    peer.handle("chat.cancel", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      validateAgentName(agent);
      const session_id = requireString(p, "session_id");

      const running = agents.getRunningEntry(agent);
      if (!running) {
        throw new CoreError({
          code: "E_NOT_FOUND",
          message: `agent "${agent}" is not running`,
        });
      }
      const res = await running.peer.call<{ ok?: boolean }>("turn.cancel", { session_id });
      return { ok: res?.ok !== false };
    });

    // Owner text for a turn already running on the agent (next model call) or, with none running, a follow-up.
    peer.handle("chat.steer", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      validateAgentName(agent);
      const session_id = requireString(p, "session_id");
      const text = requireString(p, "text");
      const by = optionalString(p, "by");
      const running = agents.getRunningEntry(agent);
      if (!running) {
        throw new CoreError({ code: "E_NOT_FOUND", message: `agent "${agent}" is not running` });
      }
      return running.peer.call<{ ok: boolean; queued: string }>("turn.steer", { session_id, text, ...(by ? { by } : {}) });
    });

    // /btw: a side answer with the chat as context; it never joins the session's history.
    peer.handle("chat.btw", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      validateAgentName(agent);
      const session_id = requireString(p, "session_id");
      const text = requireString(p, "text");
      const running = agents.getRunningEntry(agent);
      if (!running) {
        throw new CoreError({ code: "E_NOT_FOUND", message: `agent "${agent}" is not running` });
      }
      return running.peer.call<{ ok: boolean; text: string }>("turn.btw", { session_id, text }, { timeoutMs: 0 });
    });

    peer.handle("session.list", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      const sessions = await listSessions(opts.core, agent);
      return { sessions };
    });

    peer.handle("session.history", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      const session_id = requireString(p, "session_id");
      let limit: number | undefined;
      if (p.limit !== undefined && p.limit !== null) {
        if (typeof p.limit !== "number") {
          throw new CoreError({ code: "E_BAD_REQUEST", message: "limit must be an integer" });
        }
        limit = p.limit;
      }
      const messages = await getSessionHistory(opts.core, agent, session_id, limit);
      return { messages };
    });

    // Warm an agent's session from the ledger without a turn.
    peer.handle("session.warm", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      validateAgentName(agent);
      const session_id = requireString(p, "session_id");

      await agents.checkStopStatus(agent);
      await agents.startAgent(agent);

      const running = agents.getRunningEntry(agent);
      if (!running) {
        throw new CoreError({
          code: "E_UNAVAILABLE",
          message: `agent "${agent}" is not running`,
          retryable: true,
        });
      }
      const res = await running.peer.call<{ ok?: boolean }>("session.warm", { session_id });
      return { ok: res?.ok !== false };
    });

    peer.handle("model.list", () => {
      const models = loadModelsCatalog(configDir);
      return { models };
    });

    peer.handle("model.set", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      validateAgentName(agent);
      const scope = requireString(p, "scope");
      if (scope !== "agent" && scope !== "session") {
        throw new CoreError({
          code: "E_BAD_REQUEST",
          message: `scope must be "agent" or "session", got ${JSON.stringify(scope)}`,
        });
      }
      const model = requireString(p, "model");
      const session_id = optionalString(p, "session_id");
      if (scope === "session" && !session_id) {
        throw new CoreError({
          code: "E_BAD_REQUEST",
          message: "session_id is required when scope is session",
        });
      }

      if (!loadAgentProfile(configDir, agent)) {
        throw new CoreError({
          code: "E_NOT_FOUND",
          message: `agent profile "${agent}" not found`,
        });
      }

      // mr1: start (or reuse) the process before the file changes: startAgent restarts an idle agent whose model on disk
      // differs from its running one, and this model.set switches the running process live instead (one launch, not two).
      // From the file write to the bus call below there is no await, and the call records the new model when it is sent.
      await agents.startAgent(agent);
      const running = agents.getRunningEntry(agent);
      if (!running) {
        throw new CoreError({
          code: "E_UNAVAILABLE",
          message: `agent "${agent}" is not running`,
          retryable: true,
        });
      }

      if (scope === "agent") {
        rewriteAgentModel(configDir, agent, model);
      }

      const busParams: Record<string, unknown> = { scope, model };
      if (session_id !== undefined) {
        busParams.session_id = session_id;
      }
      const res = await running.peer.call<{ ok?: boolean }>("model.set", busParams);
      return { ok: res?.ok !== false };
    });

    peer.handle("events.subscribe", (rawParams) => {
      const p = asObj(rawParams);
      const agent = optionalString(p, "agent");
      if (agent !== undefined) {
        validateAgentName(agent);
      }
      const session_id = optionalString(p, "session_id");
      client.subscriptions.push({
        ...(agent !== undefined ? { agent } : {}),
        ...(session_id !== undefined ? { session_id } : {}),
      });
      return { ok: true };
    });

    peer.handle("memory.list", (rawParams) => memory.list(rawParams));

    for (const [method, fn] of Object.entries(opts.extraHandlers?.handlers ?? {})) {
      peer.handle(method, (rawParams) => fn(rawParams));
    }

    peer.handle("cron.create", (rawParams) => cron.create(rawParams));
    peer.handle("cron.list", (rawParams) => cron.list(rawParams));
    peer.handle("cron.get", (rawParams) => cron.get(rawParams));
    peer.handle("cron.update", (rawParams) => cron.update(rawParams));
    peer.handle("cron.delete", (rawParams) => cron.delete(rawParams));
    peer.handle("cron.pause", (rawParams) => cron.pause(rawParams));
    peer.handle("cron.resume", (rawParams) => cron.resume(rawParams));
    peer.handle("cron.run_now", (rawParams) => cron.runNow(rawParams));
    peer.handle("cron.runs", (rawParams) => cron.runs(rawParams));
    peer.handle("cron.run_output", (rawParams) => cron.runOutput(rawParams));

    peer.handle("checkpoints.list", (rawParams) => passthrough.checkpointsList(rawParams));
    peer.handle("checkpoints.roll", (rawParams) => passthrough.checkpointsRoll(rawParams));

    peer.handle("skills.list", async (rawParams) => {
      const p = asObj(rawParams);
      const agent = requireString(p, "agent");
      validateAgentName(agent);
      const running = agents.getRunningEntry(agent);
      if (!running || running.state !== "running") {
        throw new CoreError({
          code: "E_UNAVAILABLE",
          message: `agent "${agent}" is not running`,
          retryable: true,
        });
      }
      const res = await running.peer.call<{ skills?: unknown[] }>("skills.list", {});
      return { skills: Array.isArray(res?.skills) ? res.skills : [] };
    });
  };

  const server = net.createServer((socket) => {
    const peer = new JsonRpcPeer(socket);
    const client: ClientSession = { peer, subscriptions: [] };
    clients.add(client);
    registerClientHandlers(client);
    peer.onClose(() => {
      clients.delete(client);
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, () => {
        server.removeListener("error", reject);
        try {
          if (!isWindowsPipe(socketPath)) {
            fs.chmodSync(socketPath, 0o600);
          }
          resolve();
        } catch (err: unknown) {
          server.close(() => reject(err));
        }
      });
    });
  } catch (err: unknown) {
    await memory.close().catch(() => {});
    throw err;
  }

  memory.startPolling();

  const handoverDispatch = await registerHandoverJobs({
    scheduler: cron.scheduler,
    daily: ctxCfg.handover.daily,
    everySeconds: opts.handoverEverySeconds,
    getRunningAgents: () => agents.listRunningEntries(),
    clock: opts.schedulerClock ?? opts.handoverClock,
    log: memLog,
  });
  cron.setHandoverDispatch(handoverDispatch);
  await cron.start();

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    await cron.stop().catch(() => {});
    agents.closeAll();
    await memory.close().catch(() => {});
    for (const client of Array.from(clients)) {
      client.peer.close();
    }
    clients.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    if (!isWindowsPipe(socketPath)) {
      try {
        fs.unlinkSync(socketPath);
      } catch (err: unknown) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
          // Ignore unlink errors on cleanup.
        }
      }
    }
  };

  return { socketPath, configDir, stateDir, contextMeter, close };
}
