// Agent process lifecycle, core.v1 proc.* / stop.status calls, and core-brokered agent bus.
// Specification references:
// - specs/003-m1-agent-thinks/plan.md ("How the pieces talk", "Agent bus (changed 2026-11-21)")
// - schema/v1/aux-api.json (transport.agent_bus, agent.list, agent.start, agent.signal, bus.hello)
// - docs/78-v110-design.md 6.2, 6.7: the background agent is launched with proc.launch caps {cpu_pct}, is in the
//   agents list (last, labelled "Background work · <machine>", with its status line), and reaches bg.next / bg.done
// - harness docs/v1.3.2/v132-design.md "mr1" (findings docs/v1.3.2/mr0-model-reload.md Verdict): an agent keeps the model it
//   said bus.hello with, so startAgent restarts an idle agent whose model on disk changed (switchesModel)

import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CoreError, JsonRpcPeer, generateUuidV7 } from "@trellis/aux-sdk";
import type { CallOptions, CoreClient } from "@trellis/aux-sdk";

import {
  listAgentProfiles,
  loadAgentProfile,
  loadBusProfile,
  loadModelsCatalog,
  validateAgentName,
} from "./config.ts";
import { memoryExtensionHandler, registerMemoryBusHandlers } from "./memory.ts";
import type { MemoryService } from "./memory.ts";
import { countSessionsByAgent } from "./sessions.ts";
import { BACKGROUND_AGENT } from "./background_gate.ts";
import { backgroundLabel, nodeBackground } from "./background.ts";

/**
 * v1.2.0 M8 (R206/R207): the agent runtime's entry next to this module, with this module's own extension: main.ts in
 * the repo, main.js in the release bundle (node_modules/@trellis/aux-node/src/agents.js, stripped to plain JS by
 * scripts/release-strip-workspace.cjs), so aux-node and every agent-runtime load one copy of each package.
 */
export function agentEntrypointFor(moduleUrl: string): string {
  const file = fileURLToPath(moduleUrl);
  return path.resolve(path.dirname(file), "../../agent-runtime/src", `main${path.extname(file)}`);
}
export const DEFAULT_AGENT_ENTRYPOINT = agentEntrypointFor(import.meta.url);

export const DEFAULT_BUS_ATTACH_TIMEOUT_MS = 35_000;
export const DEFAULT_BUS_HELLO_TIMEOUT_MS = 30_000;
/** An agent process with no turn for this long is stopped; the next send / warm / cron job starts it. */
export const IDLE_AGENT_STOP_MS = 30 * 60_000;
export const IDLE_AGENT_CHECK_MS = 60_000;
/** Calls to an agent's runtime that are a turn: in flight they block the idle stop, and their start and end restart the clock. */
const TURN_METHODS = new Set(["turn.run", "turn.btw", "context.handover"]);

export type AgentState = "stopped" | "starting" | "running" | "paused";
export type AgentSignal = "pause" | "resume" | "stop" | "kill";

export interface AgentListItem {
  agent: string;
  state: AgentState;
  launch_id?: string;
  model: string;
  sessions: number;
  /** The row's name when it is not the agent id ("Background work · <machine>"). */
  label?: string;
  /** The background agent's status line ("sleeping · 0 waiting", "curator has not run since ..."). */
  status?: string;
}

/** Options of one launch (the background agent: CPU cap and its own runtime entrypoint). */
/** The config dir of this process's AgentManager (the one that answers agent.list), for nodeAgentNames. */
let managedConfigDir: string | undefined;

/**
 * The names of this node's agents: its AgentManager's profiles on disk, the background agent last (so "the first agent"
 * is never it). Reads no ledger: agent.list also counts every agent's sessions from the whole chat history
 * (docs/v1.4.0/cu43/README.md). Empty when this process runs no AgentManager.
 */
export function nodeAgentNames(): string[] {
  if (managedConfigDir === undefined) return [];
  const names = listAgentProfiles(managedConfigDir).map((p) => p.agent);
  return [...names.filter((a) => a !== BACKGROUND_AGENT), ...names.filter((a) => a === BACKGROUND_AGENT)];
}

export interface StartAgentOptions {
  caps?: { cpu_pct?: number; mem_bytes?: number; procs?: number };
  entrypoint?: string;
}

export interface BusEventPayload {
  agent: string;
  session_id: string;
  turn_id: string;
  type: string;
  ledger_event_id?: string;
  data: Record<string, unknown>;
}

interface ProcLaunchResult {
  launch_id: string;
  endpoint: string;
  pid: number;
  os_user: string;
}

interface ProcRecord {
  launch_id: string;
  kind: string;
  owner_agent?: string;
  state: string;
  pid?: number;
  caps?: { enforced?: boolean; note?: string; cpu_pct?: number };
}

interface ProcListResult {
  launches: ProcRecord[];
}

interface StopStatusResult {
  local: boolean;
  fleet: boolean;
  scope?: string;
  since?: string;
  by?: string;
  kill_inflight?: boolean;
}

interface CoreInvoker {
  invoke<R>(method: string, params: Record<string, unknown>, callOpts: CallOptions): Promise<R>;
}

interface ActiveAgentEntry {
  agent: string;
  launchId: string;
  state: "running" | "paused";
  peer: JsonRpcPeer;
  pid?: number;
  /** The clock time (ms) of the last turn start / end, approval step or start; the idle stop counts from it. */
  lastActiveAt: number;
  /** Turn calls in flight, and approval waits (exec_approval.watch) in flight; either blocks the idle stop. */
  turnsInFlight: number;
  approvalsOpen: number;
  /** A clean stop was sent; the entry is no longer handed out, a new start waits for `closed`. */
  stopping: boolean;
  /** The model this process runs (mr1): its bus.hello answer, then the last model.set of scope agent it accepted. */
  runningModel: string;
  closed: Promise<void>;
}

export interface AgentManagerOptions {
  core: CoreClient;
  configDir: string;
  memory?: MemoryService | null;
  agentEntrypoint?: string;
  busAttachTimeoutMs?: number;
  helloTimeoutMs?: number;
  onBusEvent?: (event: BusEventPayload) => void;
  /** The rendered default rules (owner rules.md, Welcome name filled); handed to each agent in bus.hello. */
  rules?: () => string;
  onAgentStopped?: (agent: string, launchId: string) => void;
  /**
   * Bus methods the node services add for their agents (BUS_EXTENSION_METHODS, e.g. change.propose from
   * wire_changes_minion.ts), filled after the services start; read per call. agent is the connected agent.
   */
  busExtensions?: { handlers: Record<string, (agent: string, params: unknown) => Promise<unknown>> };
  /** Idle time before a clean stop (default IDLE_AGENT_STOP_MS). */
  idleStopMs?: number;
  /** How often the idle sweep looks (default IDLE_AGENT_CHECK_MS); 0 = no timer, sweepIdle() is called by hand. */
  idleCheckMs?: number;
  /** The clock of the idle time (tests inject a fake one). */
  idleClock?: { now(): number };
}

/**
 * Agent bus methods served by node services through AgentManagerOptions.busExtensions.
 * memory.forget, memory.edit, memory.manage (chat tool memory_manage), skill.health (chat tool skill_health) and
 * memory.owner_change (the background agent's owner_change job) are memory-service methods: they are served on every agent's
 * peer by registerMemoryBusHandlers (memory.ts MEMORY_BUS_METHODS), next to memory.recall / memory.remember, and must NOT be
 * listed here too (this list is registered after them, so a second entry would answer E_UNAVAILABLE instead).
 */
export const BUS_EXTENSION_METHODS = [
  "change.propose",
  // The Overlord chat agent's tool `take_work` (wire_ui_overlord.ts fleetWorkBusHandlers; refused for any other agent)
  "fleet.take_work",
  "exec_approval.notice",
  "exec_approval.watch",
  "exec_approval.unwatch",
  // The agent tool `cleanup` (agent-runtime loop.ts busCall) reaches the node's clean-up through these two
  "cleanup.list",
  "cleanup.clean",
  // The background agent's job queue (background.ts; refused for any other agent)
  "bg.next",
  "bg.done",
  // The one owner profile per machine (aux-node owner_profile.ts). owner.profile = an agent's `notes` user write
  // (loop.ts ownerProfileWrite); owner.migrate = the background agent's migrate_profile job (refused for any other agent)
  "owner.profile",
  "owner.migrate",
  // The background agent's skill-health review and failure-note clean-up (memory.ts MEMORY_BACKGROUND_METHODS;
  // served by the memory service through memoryExtensionHandler unless a node service offers them; refused for any other agent)
  "skill.health_facts",
  "skill.health_review",
  "memory.agents",
  // The background agent's save check (memory.ts MEMORY_BACKGROUND_METHODS, served the same way; background only)
  "memory.save_check_facts",
  "memory.flag_conflict",
  "memory.set_fact",
  // The background agent's nightly sleep pass (memory.ts MEMORY_BACKGROUND_METHODS, served the same way; background only)
  "memory.sleep_input",
  "memory.set_importance",
  // Spend report per day by agent, mission and lane (spend.ts)
  "spend.report",
] as const;

function callCore<R>(
  core: CoreClient,
  method: string,
  params: Record<string, unknown>,
  callOpts: CallOptions = {},
): Promise<R> {
  return (core as unknown as CoreInvoker).invoke<R>(method, params, callOpts);
}

/**
 * Opens a NEW connection to the core endpoint, writes one `bus.attach` JSON-RPC line,
 * reads the single LF-terminated response line, and hands the socket + any leftover bytes
 * to a `JsonRpcPeer` speaking raw `aux.v1` bus JSON-RPC.
 * `onPeerCreated` runs synchronously before `initialBuffer` or resumed socket data is processed.
 */
async function attachCoreBus(
  coreEndpoint: string,
  agent: string,
  launchId: string,
  timeoutMs: number,
  onPeerCreated?: (peer: JsonRpcPeer) => void,
): Promise<JsonRpcPeer> {
  const socket = await new Promise<net.Socket>((resolve, reject) => {
    const s = net.createConnection({ path: coreEndpoint });
    const timer = setTimeout(() => {
      s.destroy();
      reject(new CoreError({ code: "E_TIMEOUT", message: "timed out connecting for bus.attach" }));
    }, timeoutMs);
    timer.unref();

    const onError = (err: Error): void => {
      clearTimeout(timer);
      reject(
        new CoreError({
          code: "E_UNAVAILABLE",
          message: `bus.attach connect failed: ${err.message}`,
          retryable: true,
          cause: err,
        }),
      );
    };

    s.once("error", onError);
    s.once("connect", () => {
      clearTimeout(timer);
      s.removeListener("error", onError);
      resolve(s);
    });
  });

  const reqId = generateUuidV7();
  const reqLine =
    JSON.stringify({
      jsonrpc: "2.0",
      id: reqId,
      request_id: reqId,
      method: "bus.attach",
      params: { agent, launch_id: launchId },
    }) + "\n";

  const initialBuffer = await new Promise<Buffer>((resolve, reject) => {
    let settled = false;
    let rxBuf = Buffer.alloc(0);

    const cleanup = (): void => {
      clearTimeout(timer);
      socket.removeListener("data", onData);
      socket.removeListener("error", onError);
      socket.removeListener("end", onClose);
      socket.removeListener("close", onClose);
    };

    const fail = (err: Error): void => {
      if (settled) return;
      settled = true;
      cleanup();
      socket.destroy();
      reject(err);
    };

    const timer = setTimeout(() => {
      fail(
        new CoreError({
          code: "E_UNAVAILABLE",
          message: `bus.attach for ${agent} timed out after ${timeoutMs}ms`,
          retryable: true,
        }),
      );
    }, timeoutMs);
    timer.unref();

    const onError = (err: Error): void => {
      fail(
        new CoreError({
          code: "E_UNAVAILABLE",
          message: `bus.attach socket error: ${err.message}`,
          retryable: true,
          cause: err,
        }),
      );
    };

    const onClose = (): void => {
      fail(
        new CoreError({
          code: "E_UNAVAILABLE",
          message: "bus.attach socket closed before response",
          retryable: true,
        }),
      );
    };

    const onData = (chunk: Buffer): void => {
      rxBuf = rxBuf.length === 0 ? chunk : Buffer.concat([rxBuf, chunk]);
      const nlIndex = rxBuf.indexOf(0x0a);
      if (nlIndex === -1) return;

      let lineBuf = rxBuf.subarray(0, nlIndex);
      if (lineBuf.length > 0 && lineBuf[lineBuf.length - 1] === 0x0d) {
        lineBuf = lineBuf.subarray(0, lineBuf.length - 1);
      }
      const leftover = rxBuf.subarray(nlIndex + 1);
      const lineStr = lineBuf.toString("utf8");

      let resp: { result?: { ok?: boolean }; error?: unknown };
      try {
        resp = JSON.parse(lineStr) as { result?: { ok?: boolean }; error?: unknown };
      } catch (err: unknown) {
        fail(
          new CoreError({
            code: "E_INTERNAL",
            message: `invalid JSON from core on bus.attach: ${(err as Error).message}`,
            cause: err,
          }),
        );
        return;
      }

      if (resp.error !== undefined && resp.error !== null) {
        fail(CoreError.fromWire(resp.error, reqId));
        return;
      }

      if (!resp.result || resp.result.ok !== true) {
        fail(
          new CoreError({
            code: "E_UNAVAILABLE",
            message: `bus.attach returned ok=${String(resp.result?.ok)}`,
            retryable: true,
          }),
        );
        return;
      }

      settled = true;
      cleanup();
      socket.pause();
      resolve(leftover);
    };

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("end", onClose);
    socket.on("close", onClose);

    socket.write(reqLine, "utf8", (writeErr) => {
      if (writeErr) {
        fail(
          new CoreError({
            code: "E_UNAVAILABLE",
            message: `bus.attach write failed: ${writeErr.message}`,
            retryable: true,
            cause: writeErr,
          }),
        );
      }
    });
  });

  const peer = new JsonRpcPeer(socket, { initialBuffer });
  onPeerCreated?.(peer);
  socket.resume();
  return peer;
}

export class AgentManager {
  private readonly core: CoreClient;
  private readonly configDir: string;
  private readonly memory: MemoryService | null;
  private readonly busExtensions: AgentManagerOptions["busExtensions"];
  private readonly agentEntrypoint: string;
  private readonly busAttachTimeoutMs: number;
  private readonly helloTimeoutMs: number;
  private readonly rules?: () => string;
  private readonly onBusEvent?: (event: BusEventPayload) => void;
  private readonly onAgentStopped?: (agent: string, launchId: string) => void;

  private readonly active = new Map<string, ActiveAgentEntry>();
  private readonly starting = new Map<string, Promise<{ launch_id: string }>>();
  private readonly idleStopMs: number;
  private readonly idleCheckMs: number;
  private readonly idleClock: { now(): number };
  private idleTimer: NodeJS.Timeout | null = null;

  constructor(opts: AgentManagerOptions) {
    this.core = opts.core;
    this.configDir = opts.configDir;
    managedConfigDir = opts.configDir;
    this.memory = opts.memory ?? null;
    this.busExtensions = opts.busExtensions;
    this.agentEntrypoint = opts.agentEntrypoint ?? DEFAULT_AGENT_ENTRYPOINT;
    this.busAttachTimeoutMs = opts.busAttachTimeoutMs ?? DEFAULT_BUS_ATTACH_TIMEOUT_MS;
    this.helloTimeoutMs = opts.helloTimeoutMs ?? DEFAULT_BUS_HELLO_TIMEOUT_MS;
    this.rules = opts.rules;
    this.onBusEvent = opts.onBusEvent;
    this.onAgentStopped = opts.onAgentStopped;
    this.idleStopMs = opts.idleStopMs ?? IDLE_AGENT_STOP_MS;
    this.idleCheckMs = opts.idleCheckMs ?? IDLE_AGENT_CHECK_MS;
    this.idleClock = opts.idleClock ?? { now: () => Date.now() };
  }

  getRunningEntry(agent: string): { launchId: string; state: "running" | "paused"; peer: JsonRpcPeer; pid?: number } | null {
    const entry = this.active.get(agent);
    if (!entry || entry.peer.isClosed || entry.stopping) {
      return null;
    }
    return { launchId: entry.launchId, state: entry.state, peer: entry.peer, ...(entry.pid ? { pid: entry.pid } : {}) };
  }

  /** The caps core applied to the agent's running launch (proc.list caps: enforced, note), or null. */
  async launchCaps(agent: string): Promise<{ enforced: boolean; note?: string; cpu_pct?: number } | null> {
    const res = await callCore<ProcListResult>(this.core, "proc.list", { filter: { owner_agent: agent, kind: "agent", state: "running" } });
    const rec = (res?.launches ?? []).find((l) => l.state === "running" && l.owner_agent === agent);
    if (!rec?.caps) return null;
    return {
      enforced: rec.caps.enforced === true,
      ...(typeof rec.caps.note === "string" && rec.caps.note ? { note: rec.caps.note } : {}),
      ...(typeof rec.caps.cpu_pct === "number" ? { cpu_pct: rec.caps.cpu_pct } : {}),
    };
  }

  hasRunningAgents(): boolean {
    for (const entry of this.active.values()) {
      if (!entry.peer.isClosed && entry.state === "running") {
        return true;
      }
    }
    return false;
  }

  listRunningEntries(): Array<{ agent: string; launchId: string; peer: JsonRpcPeer }> {
    const out: Array<{ agent: string; launchId: string; peer: JsonRpcPeer }> = [];
    for (const entry of this.active.values()) {
      if (!entry.peer.isClosed && !entry.stopping && entry.state === "running") {
        out.push({ agent: entry.agent, launchId: entry.launchId, peer: entry.peer });
      }
    }
    return out;
  }

  async checkStopStatus(agent?: string): Promise<void> {
    const status = await callCore<StopStatusResult>(this.core, "stop.status", {});
    if (status?.local === true || status?.fleet === true) {
      throw new CoreError({
        code: "E_STOPPED",
        message: "emergency stop is active",
      });
    }
    if (agent) {
      const entry = this.active.get(agent);
      if (entry && !entry.peer.isClosed && entry.state === "paused") {
        throw new CoreError({
          code: "E_STOPPED",
          message: `agent "${agent}" is paused`,
        });
      }
    }
  }

  async startAgent(agent: string, opts: StartAgentOptions = {}): Promise<{ launch_id: string }> {
    validateAgentName(agent);

    const profile = loadAgentProfile(this.configDir, agent);
    if (!profile) {
      throw new CoreError({
        code: "E_NOT_FOUND",
        message: `agent profile "${agent}" not found`,
      });
    }

    const existing = this.active.get(agent);
    let switchFrom: ActiveAgentEntry | null = null;
    if (existing && !existing.peer.isClosed && !existing.stopping) {
      existing.lastActiveAt = this.idleClock.now(); // a send, warm or cron job is use: the idle clock restarts
      if (!this.switchesModel(existing, profile.model)) return { launch_id: existing.launchId };
      existing.stopping = true; // set before any await: from here no caller is handed this process
      switchFrom = existing;
    }

    const inflight = this.starting.get(agent);
    if (inflight) {
      return inflight;
    }

    const stopping = existing && !existing.peer.isClosed ? existing : null;
    const task = (async () => {
      // mr1: the clean stop of agent.signal stop; when it does not go out, waitStopped kills the process after 5 s
      if (switchFrom) await callCore(this.core, "proc.signal", { launch_id: switchFrom.launchId, signal: "stop" }).catch(() => {});
      if (stopping) await this.waitStopped(stopping); // M6: a send that meets an idle stop in progress starts a fresh agent
      return this.doStartAgent(agent, opts);
    })().finally(() => {
      if (this.starting.get(agent) === task) {
        this.starting.delete(agent);
      }
    });
    this.starting.set(agent, task);
    return task;
  }

  /**
   * mr1: true when the agent files now hold another model than the one this process said bus.hello with, and the process
   * can be stopped now: running (not paused), no turn and no approval in flight, no start in progress, not the background
   * agent (its jobs are not counted as turns). A busy agent keeps its process; the first start after its turn switches.
   */
  private switchesModel(entry: ActiveAgentEntry, model: string): boolean {
    if (model === entry.runningModel) return false;
    if (entry.agent === BACKGROUND_AGENT || entry.state !== "running") return false;
    return entry.turnsInFlight === 0 && entry.approvalsOpen === 0 && !this.starting.has(entry.agent);
  }

  private async doStartAgent(agent: string, opts: StartAgentOptions = {}): Promise<{ launch_id: string }> {
    const launchRes = await callCore<ProcLaunchResult>(this.core, "proc.launch", {
      kind: "agent",
      owner_agent: agent,
      argv: [process.execPath, opts.entrypoint ?? this.agentEntrypoint],
      ...(opts.caps ? { caps: opts.caps } : {}),
    });
    const launchId = launchRes.launch_id;
    if (!launchId) {
      throw new CoreError({
        code: "E_INTERNAL",
        message: "proc.launch did not return launch_id",
      });
    }

    let peer!: JsonRpcPeer;
    let helloPromise!: Promise<string>;
    try {
      peer = await attachCoreBus(
        this.core.endpoint,
        agent,
        launchId,
        this.busAttachTimeoutMs,
        (createdPeer) => {
          helloPromise = this.awaitBusHello(createdPeer, agent, launchId);
        },
      );
    } catch (err: unknown) {
      await callCore(this.core, "proc.signal", { launch_id: launchId, signal: "kill" }).catch(() => {});
      throw err;
    }

    let runningModel: string;
    try {
      runningModel = await helloPromise;
    } catch (err: unknown) {
      peer.close();
      await callCore(this.core, "proc.signal", { launch_id: launchId, signal: "kill" }).catch(() => {});
      throw err;
    }

    let markClosed!: () => void;
    const entry: ActiveAgentEntry = {
      agent,
      launchId,
      state: "running",
      peer,
      lastActiveAt: this.idleClock.now(),
      turnsInFlight: 0,
      approvalsOpen: 0,
      stopping: false,
      runningModel,
      closed: new Promise<void>((resolve) => (markClosed = resolve)),
      ...(typeof launchRes.pid === "number" && launchRes.pid > 0 ? { pid: launchRes.pid } : {}),
    };
    this.active.set(agent, entry);
    this.trackCalls(entry);
    this.ensureIdleTimer();

    peer.onNotification("event", (params) => {
      this.handleBusEventNotification(agent, params);
    });

    peer.onClose(() => {
      const current = this.active.get(agent);
      if (current === entry) {
        this.active.delete(agent);
      }
      if (this.active.size === 0) this.stopIdleTimer(); // M6: no agent left, nothing to sweep until the next start
      markClosed();
      this.onAgentStopped?.(agent, launchId);
    });

    return { launch_id: launchId };
  }

  /**
   * Wraps the agent peer's call() so turn calls are counted (in flight blocks the idle stop; start and end restart its clock),
   * and a model.set of scope agent the process accepts becomes its runningModel (mr1: aux.v1 model.set switches it live, so
   * the next start does not restart it for the model now in its file).
   */
  private trackCalls(entry: ActiveAgentEntry): void {
    const peer = entry.peer;
    const original = peer.call.bind(peer) as (method: string, params?: unknown, options?: unknown) => Promise<unknown>;
    (peer as unknown as { call: typeof original }).call = (method, params, options) => {
      if (method === "model.set") {
        const p = (params ?? {}) as { scope?: unknown; model?: unknown };
        if (p.scope !== "agent" || typeof p.model !== "string") return original(method, params, options);
        // recorded when sent, so a start racing the answer does not restart the process for the model it is switching to;
        // a refused or failed switch puts the previous model back
        const model = p.model;
        const previous = entry.runningModel;
        entry.runningModel = model;
        const undo = (): void => {
          if (entry.runningModel === model) entry.runningModel = previous;
        };
        return original(method, params, options).then(
          (r) => {
            if ((r as { ok?: unknown } | null)?.ok === false) undo();
            return r;
          },
          (err: unknown) => {
            undo();
            throw err;
          },
        );
      }
      if (!TURN_METHODS.has(method)) return original(method, params, options);
      entry.turnsInFlight++;
      entry.lastActiveAt = this.idleClock.now();
      const done = (): void => {
        entry.turnsInFlight--;
        entry.lastActiveAt = this.idleClock.now();
      };
      let res: Promise<unknown>;
      try {
        res = original(method, params, options);
      } catch (err) {
        done();
        throw err;
      }
      return res.finally(done);
    };
  }

  /** An approval waiting for the owner (exec_approval.watch in flight) blocks the idle stop; every approval step is activity. */
  private trackApproval(agent: string, method: string, result: Promise<unknown>): Promise<unknown> {
    if (!method.startsWith("exec_approval.")) return result;
    const entry = this.active.get(agent);
    if (!entry) return result;
    entry.lastActiveAt = this.idleClock.now();
    if (method !== "exec_approval.watch") return result;
    entry.approvalsOpen++;
    return Promise.resolve(result).finally(() => {
      entry.approvalsOpen--;
      entry.lastActiveAt = this.idleClock.now();
    });
  }

  /**
   * Stops every agent (not the background agent, which has its own rule; not a paused one) that has had no turn for
   * idleStopMs and has no turn running, no approval open and no start in progress. The stop is the clean one of agent.signal stop;
   * the next send / session.warm / cron job starts the agent again (startAgent). Returns how many stops were sent.
   */
  async sweepIdle(): Promise<number> {
    const now = this.idleClock.now();
    const due: ActiveAgentEntry[] = [];
    for (const entry of this.active.values()) {
      if (entry.agent === BACKGROUND_AGENT || entry.peer.isClosed || entry.stopping || entry.state !== "running") continue;
      if (entry.turnsInFlight > 0 || entry.approvalsOpen > 0 || this.starting.has(entry.agent)) continue;
      if (now - entry.lastActiveAt < this.idleStopMs) continue;
      entry.stopping = true; // set before any await: from here no caller is handed this process
      due.push(entry);
    }
    const results = await Promise.all(
      due.map(async (entry) => {
        try {
          await this.signalAgent(entry.agent, "stop");
          return 1;
        } catch {
          entry.stopping = false; // the stop did not go out: the agent stays usable and is looked at again next sweep
          return 0;
        }
      }),
    );
    return results.reduce<number>((a, b) => a + b, 0);
  }

  /** Waits for a process told to stop to close (kill after 5 s) so a new start does not meet the old one. */
  private async waitStopped(entry: ActiveAgentEntry): Promise<void> {
    const closedWithin = async (ms: number): Promise<boolean> => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), ms);
        timer.unref();
      });
      try {
        return await Promise.race([entry.closed.then(() => true), timeout]);
      } finally {
        clearTimeout(timer);
      }
    };
    if (await closedWithin(5_000)) return;
    await callCore(this.core, "proc.signal", { launch_id: entry.launchId, signal: "kill" }).catch(() => {});
    entry.peer.close();
    if (await closedWithin(5_000)) return;
    throw new CoreError({ code: "E_UNAVAILABLE", message: `agent "${entry.agent}" did not stop`, retryable: true });
  }

  private ensureIdleTimer(): void {
    if (this.idleTimer || this.idleCheckMs <= 0) return;
    this.idleTimer = setInterval(() => {
      void this.sweepIdle().catch(() => 0);
      if (this.active.size === 0) this.stopIdleTimer(); // no agent left: nothing to look at until the next start
    }, this.idleCheckMs);
    this.idleTimer.unref();
  }

  private stopIdleTimer(): void {
    if (this.idleTimer) clearInterval(this.idleTimer);
    this.idleTimer = null;
  }

  idleTimerRunning(): boolean {
    return this.idleTimer !== null;
  }

  /** Resolves with the model handed to the agent in the bus.hello answer. */
  private awaitBusHello(peer: JsonRpcPeer, agent: string, launchId: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      let settled = false;

      const finishErr = (err: CoreError): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        peer.onAnyRequest(null);
        peer.onAnyNotification(null);
        reject(err);
      };

      const timer = setTimeout(() => {
        finishErr(
          new CoreError({
            code: "E_TIMEOUT",
            message: `agent "${agent}" did not send bus.hello within ${this.helloTimeoutMs}ms`,
          }),
        );
      }, this.helloTimeoutMs);
      timer.unref();

      const unsubClose = peer.onClose(() => {
        finishErr(
          new CoreError({
            code: "E_UNAVAILABLE",
            message: `bus closed before bus.hello from "${agent}"`,
            retryable: true,
          }),
        );
      });

      // Refuse any request or notification sent before bus.hello.
      peer.onAnyRequest((method) => {
        const err = new CoreError({
          code: "E_BAD_REQUEST",
          message: `expected bus.hello as first message, got ${method}`,
        });
        queueMicrotask(() => finishErr(err));
        throw err;
      });

      peer.onAnyNotification((method) => {
        finishErr(
          new CoreError({
            code: "E_BAD_REQUEST",
            message: `expected bus.hello as first message, got notification ${method}`,
          }),
        );
      });

      peer.handle("bus.hello", (rawParams) => {
        if (settled) {
          throw new CoreError({ code: "E_CONFLICT", message: "bus.hello already completed" });
        }
        const p =
          rawParams && typeof rawParams === "object" && !Array.isArray(rawParams)
            ? (rawParams as Record<string, unknown>)
            : {};
        if (typeof p.agent !== "string" || p.agent !== agent) {
          const err = new CoreError({
            code: "E_BAD_REQUEST",
            message: `bus.hello agent mismatch: expected ${agent}, got ${String(p.agent)}`,
          });
          queueMicrotask(() => finishErr(err));
          throw err;
        }
        if (typeof p.launch_id !== "string" || p.launch_id !== launchId) {
          const err = new CoreError({
            code: "E_BAD_REQUEST",
            message: `bus.hello launch_id mismatch: expected ${launchId}, got ${String(p.launch_id)}`,
          });
          queueMicrotask(() => finishErr(err));
          throw err;
        }

        let profile: ReturnType<typeof loadBusProfile>;
        try {
          profile = loadBusProfile(this.configDir, agent);
        } catch (cfgErr: unknown) {
          const err =
            cfgErr instanceof CoreError
              ? cfgErr
              : new CoreError({ code: "E_INTERNAL", message: `profile for "${agent}": ${String(cfgErr)}` });
          queueMicrotask(() => finishErr(err));
          throw err;
        }
        if (!profile) {
          const err = new CoreError({
            code: "E_NOT_FOUND",
            message: `agent profile "${agent}" not found`,
          });
          queueMicrotask(() => finishErr(err));
          throw err;
        }
        if (this.rules) {
          try {
            profile = { ...profile, rules: this.rules() } as typeof profile;
          } catch {
            /* rules are best effort: the agent falls back to the default text */
          }
        }
        const catalog = loadModelsCatalog(this.configDir);

        settled = true;
        clearTimeout(timer);
        unsubClose();
        peer.onAnyRequest(null);
        peer.onAnyNotification(null);
        peer.handle("bus.hello", () => {
          throw new CoreError({ code: "E_CONFLICT", message: "duplicate bus.hello" });
        });
        registerMemoryBusHandlers(peer, agent, this.memory);
        for (const method of BUS_EXTENSION_METHODS) {
          peer.handle(method, (params) => {
            const h = this.busExtensions?.handlers[method] ?? memoryExtensionHandler(this.memory, method);
            if (!h) throw new CoreError({ code: "E_UNAVAILABLE", message: `${method}: not offered on this node`, retryable: false });
            return this.trackApproval(agent, method, h(agent, params));
          });
        }
        resolve(profile.model);
        return { profile, catalog };
      });
    });
  }

  private handleBusEventNotification(defaultAgent: string, rawParams: unknown): void {
    if (!rawParams || typeof rawParams !== "object" || Array.isArray(rawParams)) {
      return;
    }
    const p = rawParams as Record<string, unknown>;
    const agent = typeof p.agent === "string" && p.agent.length > 0 ? p.agent : defaultAgent;
    const session_id = typeof p.session_id === "string" ? p.session_id : "";
    const turn_id = typeof p.turn_id === "string" ? p.turn_id : "";
    const type = typeof p.type === "string" ? p.type : "";
    if (!type) return;

    const ev: BusEventPayload = {
      agent,
      session_id,
      turn_id,
      type,
      data:
        p.data && typeof p.data === "object" && !Array.isArray(p.data)
          ? (p.data as Record<string, unknown>)
          : {},
    };
    if (typeof p.ledger_event_id === "string" && p.ledger_event_id.length > 0) {
      ev.ledger_event_id = p.ledger_event_id;
    }
    this.onBusEvent?.(ev);
  }

  async signalAgent(agent: string, signal: AgentSignal): Promise<{ ok: boolean }> {
    validateAgentName(agent);
    if (signal !== "pause" && signal !== "resume" && signal !== "stop" && signal !== "kill") {
      throw new CoreError({
        code: "E_BAD_REQUEST",
        message: `invalid signal ${JSON.stringify(signal)}`,
      });
    }

    let launchId = this.active.get(agent)?.launchId;
    if (!launchId) {
      const listRes = await callCore<ProcListResult>(this.core, "proc.list", {
        filter: { owner_agent: agent, kind: "agent", state: "running" },
      });
      const running = (listRes?.launches ?? []).find((l) => l.state === "running");
      launchId = running?.launch_id;
    }

    if (!launchId) {
      throw new CoreError({
        code: "E_NOT_FOUND",
        message: `agent "${agent}" has no running launch`,
      });
    }

    const res = await callCore<{ ok: boolean }>(this.core, "proc.signal", {
      launch_id: launchId,
      signal,
    });

    const activeEntry = this.active.get(agent);
    if (activeEntry && activeEntry.launchId === launchId) {
      if (signal === "pause") activeEntry.state = "paused";
      else if (signal === "resume") activeEntry.state = "running";
    }

    return { ok: res?.ok === true };
  }

  async listAgents(): Promise<AgentListItem[]> {
    const profiles = listAgentProfiles(this.configDir);
    const [procRes, sessionCounts] = await Promise.all([
      callCore<ProcListResult>(this.core, "proc.list", {
        filter: { kind: "agent" },
      }),
      countSessionsByAgent(this.core),
    ]);

    const runningByAgent = new Map<string, ProcRecord>();
    for (const launch of procRes?.launches ?? []) {
      if (launch.state === "running" && launch.owner_agent) {
        runningByAgent.set(launch.owner_agent, launch);
      }
    }

    const items: AgentListItem[] = [];
    for (const { agent, profile } of profiles) {
      const activeEntry = this.active.get(agent);
      const procRunning = runningByAgent.get(agent);
      let state: AgentState = "stopped";
      let launchId: string | undefined;

      if (this.starting.has(agent)) {
        state = "starting";
      } else if (activeEntry && !activeEntry.peer.isClosed) {
        state = activeEntry.state;
        launchId = activeEntry.launchId;
      } else if (procRunning) {
        state = "running";
        launchId = procRunning.launch_id;
      }

      const item: AgentListItem = {
        agent,
        state,
        model: profile.model,
        sessions: sessionCounts.get(agent) ?? 0,
      };
      if (launchId) {
        item.launch_id = launchId;
      }
      if (agent === BACKGROUND_AGENT) {
        const bg = nodeBackground().service;
        let st: ReturnType<NonNullable<typeof bg>["status"]> | undefined;
        try {
          st = bg?.status();
        } catch {
          st = undefined; // the row still shows, without its status line
        }
        item.label = st?.label ?? backgroundLabel(bg?.machine ?? os.hostname());
        item.status = st?.line ?? "sleeping · 0 waiting";
      }
      items.push(item);
    }

    // The background agent is listed last, so "the first agent" (a node's default agent) is never it
    return [...items.filter((i) => i.agent !== BACKGROUND_AGENT), ...items.filter((i) => i.agent === BACKGROUND_AGENT)];
  }

  closeAll(): void {
    if (managedConfigDir === this.configDir) managedConfigDir = undefined;
    this.stopIdleTimer();
    for (const entry of this.active.values()) {
      entry.peer.close();
    }
    this.active.clear();
  }
}
