// Fleet and mission services of the aux node (specs/009-missions/tasks.md O9d hook startFleet).
// Specification references:
// - docs/spec/03-architecture.md A8 (minion task intake, log.tail) and A9 (overlord work queue, dispatch), flow 6.2
// - docs/spec/05-design.md section 4 rows task.* and log.tail, section 3.5 (fleet.db task tables, missions)
// - specs/009-missions/spec.md design decisions (the app of a task is an origin in the task, never a fixed app)
//
// On the overlord: the A9 queue (fleet.db), the dispatch loop fed by minion task.* events and the last hello per
// node, and (config [mission] enabled, default true on the overlord) the mission store, planner and fan-out
// (mission.db). On a minion: the A8 task runner fed by task.assign/task.cancel, and the log.tail handler.
// Every service talks to the core through one FleetCorePort, so tests drive it with a fake core.
// Mission cards (docs/v1.3.0/mission-cards-design.md 8.3, MC7 S4a): a card's task.result report rides the overlord's own
// task_result (cardReportQueue) on both paths, a minion's and the main machine's own runner; the dispatcher's bodyFor fills
// card.information.from_cards from the parents' accepted results right before task.assign (CardBook, fed by missions.ts).
// A card's questions (same design, 2.7 and 8.1, MC8 S4b) become chat approvals on the machine that runs the card (cardAskReporter),
// ride the minion_approval forward to the overlord's chat, and the owner's answer goes back to that runner as task.steer.

import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { randomUUID } from "node:crypto";

import type { CoreClient, LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { LogRing } from "../../aux-sdk/src/log.ts";
import { FleetTasks, TaskStore, fleetTaskHandlers } from "../../fleet/src/queue/index.ts";
import { BODY_WAIT_REASON, DispatchLoop, MINION_TASK_KINDS, consumeTaskEvent, type DispatchQueue, type MinionInfo, type Reclaimed } from "../../fleet/src/dispatch/index.ts";
import { CardBook, cardReportQueue } from "../../mission/src/card/accept.ts";
import { dropText } from "../../mission/src/plan/resume.ts";
import { createFindingsFeed, createTaskContext, machineWork } from "../../mission/src/chat/task_context.ts";
import { setSelfTaskContext } from "./agent_chat_route.ts";
import { TaskRunner, type AgentsPort } from "../../fleet/src/minion/index.ts";
import type { MissionRunner } from "../../mission/src/runner/index.ts";
import { MissionStore, Missions, missionHandlers } from "../../mission/src/index.ts";
import type { ApprovalNoticeIn } from "../../mission/src/assist/index.ts";
import { cardAskReporter } from "../../mission/src/assist/approvals.ts";
import { fanoutHandlers, onlineMinions, planMission, planToolHandlers, type RunTurnFn } from "../../mission/src/plan/index.ts";
import { loadAuxToml, type AuxToml } from "./config.ts";
import { computeBackoffMs, writeLogLine } from "./node.ts";
import { resolveAgentHome } from "./passthrough.ts";
import { wireFleetMemory } from "./wire_fleetmem.ts";
import { wireChangesMinion } from "./wire_changes_minion.ts";
import { feedLocalMode, wireTrustMinion } from "./wire_trust_minion.ts";
import { wireTailMinion } from "./wire_tail_minion.ts";
import { wireUiMinion } from "./wire_ui_minion.ts";
import { LOG_TAIL_KIND, attachLogTail, createLogTailHandler, type LogSource, type LogTailReply } from "./logtail.ts";

/** One verified fleet message from core fleet.subscribe (fleetd.Delivery). */
export interface FleetDelivery {
  subject?: string;
  from?: string;
  envelope: { kind: string; sender?: string; corr_id?: string; payload?: unknown };
}

/** The core calls the fleet services need. socketFleetCore adapts the real core; tests pass a fake. */
export interface FleetCorePort {
  hello(): Promise<{ role: string; node_id?: string }>;
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  /** fleet.subscribe: deliveries of the given kinds until the returned function is called. */
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void): () => void;
  ledgerAppend(events: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]>;
  /** Answers an O2M request (log.tail) by its corr_id. */
  reply(corrId: string, payload: unknown): Promise<void>;
}

export interface FleetContext {
  core: CoreClient | null;
  configDir?: string;
  auxToml?: AuxToml;
  stateDir?: string;
  onError?: (err: unknown) => void;
  /** Structured log sink (defaults to writeLogLine on stderr). */
  log?: (entry: { level: "debug" | "info" | "warn" | "error"; msg: string; [k: string]: unknown }) => void;
  /** Overrides the socket adapter around `core` (tests). */
  fleetCore?: FleetCorePort;
  /** Minion: runs task turns on local agents. Default lists none, so every task is refused as unknown_agent. */
  agents?: AgentsPort;
  /** Minion: the mission runner (missions.ts); its agents/sender/storeResult wrap the TaskRunner's, so a mission
   * turn runs with the app it opened, reports each step as task.progress and carries mission_id. */
  missionRunner?: Pick<MissionRunner, "agents" | "sender" | "storeResult"> & Partial<Pick<MissionRunner, "steer">>;
  /** Minion: the A10 pane controller (main.ts startPanes); wireTrustMinion installs the mode gate on it. */
  paneController?: ({ setModeGate?(gate: import("../../pane/src/index.ts").ModeGate | null): void } & Partial<import("../../mission/src/openapp/minion.ts").OpenAppPanes>) | null;
  /** This node's chat approvals (agent_control.ts): a pane action Agent Chat on the overlord asks for forwards its notices. */
  chatApprovals?: Pick<import("../../mission/src/assist/index.ts").ChatApprovals, "subscribe"> & Partial<Pick<import("../../mission/src/assist/index.ts").ChatApprovals, "notice" | "setCardAnswer">>;
  /** Overlord: starts the planning turn for mission.plan via handle.plan(). */
  runTurn?: RunTurnFn;
  /** Minion: records served by log.tail. Default: an in-memory ring. */
  logSource?: LogSource;
  /** Dispatch tick (default 5 s). */
  tickMs?: number;
  /** Clock for lease checks (tests use a fake one). */
  now?: () => Date;
  /** Overlord: the accepted card results and return notes the dispatcher puts into a card at send time (default: overlordCardBook). */
  cardBook?: CardBook;
}

export interface FleetConfig {
  mission: { enabled: boolean };
  /** Minion: `[fleet] agent`, the local agent that runs tasks naming none (default: the first local agent). */
  agent?: string;
}

export type Handler = (params: unknown) => Promise<unknown>;

export interface FleetHandle {
  role: string;
  /** Overlord aux API methods: fleet.tasks.*, mission.create, mission.plan, mission.plan_edit, mission.start. */
  handlers: Record<string, Handler>;
  tasks?: FleetTasks;
  dispatch?: DispatchLoop;
  missions?: Missions;
  runner?: TaskRunner;
  /** One dispatch pass (overlord). */
  tick(): Promise<void>;
  /** Runs the overlord planning turn for a mission (needs ctx.runTurn). */
  plan?(mission_id: string): Promise<unknown>;
  /** Minion: agent bus methods (change.propose) for the agent manager (main.ts busExtensions). */
  busHandlers?: Record<string, (agent: string, params: unknown) => Promise<unknown>>;
  close(): Promise<void>;
}

export const DEFAULT_TICK_MS = 5_000;

/** The overlord's card book: missions.ts (the review lane) fills it from the ledger, the dispatch loop here reads it at send time. */
export const overlordCardBook = new CardBook();

function fleetConfigFromAux(aux: AuxToml, role: string): FleetConfig {
  return {
    mission: { enabled: aux.mission.enabled ?? role === "overlord" },
    ...(aux.fleet.agent !== undefined ? { agent: aux.fleet.agent } : {}),
  };
}

/** `[mission] enabled` from aux.toml; default true on the overlord, false elsewhere. */
export function loadFleetConfig(configDir: string | undefined, role: string): FleetConfig {
  return fleetConfigFromAux(loadAuxToml(configDir), role);
}

/** The node's default agent: `[fleet] agent` in aux.toml, else the first local agent (what a task.assign for a named minion runs on). */
export async function nodeDefaultAgent(o: { listAgents: () => Promise<Array<{ agent: string }>>; configAgent?: string; onError?: (err: unknown) => void }): Promise<string | undefined> {
  if (o.configAgent) return o.configAgent;
  try {
    return (await o.listAgents())[0]?.agent;
  } catch (err) {
    o.onError?.(err);
    return undefined;
  }
}

/**
 * The agent a pane that nobody else holds is opened for (a shared skill's hidden test pane). Core opens a pane only for an agent account
 * that exists on THIS node: the overlord node (Ryzen) has "overlord"; a minion has only its own agents (e.g. "coder"), so it gets its default
 * agent, never "overlord".
 */
export async function nodePaneAgent(o: { listAgents: () => Promise<Array<{ agent: string }>>; configAgent?: string; onError?: (err: unknown) => void }): Promise<string | undefined> {
  let names: string[];
  try {
    names = (await o.listAgents()).map((a) => a.agent); // one look per pane open
  } catch (err) {
    if (!o.configAgent) o.onError?.(err);
    return o.configAgent; // the list is not available: the configured agent, unverified
  }
  if (names.includes("overlord")) return "overlord";
  // a [fleet] agent that is not an account here (stale or mistyped aux.toml) would be refused by core (E_NOT_FOUND): the first agent that exists
  return o.configAgent && names.includes(o.configAgent) ? o.configAgent : names[0];
}

const noAgents: AgentsPort = {
  listAgents: async () => [],
  runTurn: async () => {
    throw new Error("no agent runner wired for fleet tasks");
  },
  cancelTurn: async () => {},
};

/** Dispatch minion directory: fleet.status online nodes joined with the agents of their last hello. */
export function minionDirectory(status: unknown, hellos: ReadonlyMap<string, MinionInfo["agents"]>): MinionInfo[] {
  return onlineMinions(status).map((m) => ({ node_id: m.node_id, online: true, agents: hellos.get(m.node_id) ?? [] }));
}

function helloAgents(payload: unknown): MinionInfo["agents"] {
  const agents = (payload as { agents?: unknown } | null)?.agents;
  if (!Array.isArray(agents)) return [];
  return agents
    .filter((a): a is { agent: string; capabilities?: unknown } => typeof a?.agent === "string")
    .map((a) => ({ agent: a.agent, capabilities: Array.isArray(a.capabilities) ? a.capabilities.filter((c): c is string => typeof c === "string") : [] }));
}

/** Lease the overlord keeps alive for a running chat watch task (reclaim would otherwise requeue it ~2 min after the first look). */
export const WATCH_LEASE_MS = 120_000;

/** Renews the lease of every claimed/running task that is a chat-work watch job. It ends when the task leaves running (stop, mission end). */
export function holdWatchLeases(queue: DispatchQueue, leases: DispatchLoop["leases"], now: Date, leaseMs = WATCH_LEASE_MS): number {
  let n = 0;
  for (const t of queue.store.list({ state: ["claimed", "running"] })) {
    let body: { chat_work?: unknown; watch?: unknown } | null = null;
    try { body = JSON.parse(t.body) as typeof body; } catch { body = null; }
    if (!body || body.chat_work !== true || !body.watch) continue;
    const run = queue.store.runs(t.task_id).find((r) => r.state !== "ended");
    if (!run) continue;
    leases.renew(run.run_id, new Date(now.getTime() + leaseMs).toISOString());
    n++;
  }
  return n;
}

export async function startFleet(ctx: FleetContext): Promise<FleetHandle | void> {
  const port = ctx.fleetCore ?? (ctx.core ? socketFleetCore(ctx.core, ctx.onError) : null);
  if (!port) return;
  const onError = ctx.onError ?? (() => {});
  let role: string;
  try {
    role = (await port.hello()).role || "minion";
  } catch (err) {
    onError(err);
    return;
  }
  const auxToml = ctx.auxToml ?? loadAuxToml(ctx.configDir);
  return role === "overlord" ? startOverlord(ctx, port, auxToml, onError) : startMinion(ctx, port, role, auxToml, onError);
}

function dbPath(stateDir: string | undefined, name: string): string {
  if (!stateDir) return ":memory:";
  fs.mkdirSync(stateDir, { recursive: true });
  return path.join(stateDir, name);
}

/** The note of this machine's mission work for Agent Chat, built again per turn from the runner's records, the ledger's findings and the task's progress. */
export function workContextOf(port: Pick<FleetCorePort, "call">): () => Promise<string> {
  return createTaskContext({
    tasks: () => machineWork.tasks(),
    findings: createFindingsFeed((p) => Promise.resolve(port.call("ledger.read", p)) as never),
  });
}

function startOverlord(ctx: FleetContext, port: FleetCorePort, auxToml: AuxToml, onError: (err: unknown) => void): FleetHandle {
  const config = fleetConfigFromAux(auxToml, "overlord");
  const append = (events: LedgerAppendEventInput[]) => port.ledgerAppend(events);
  const taskStore = new TaskStore(dbPath(ctx.stateDir, "fleet.db"));
  const tasks = new FleetTasks({ store: taskStore, append });
  const hellos = new Map<string, MinionInfo["agents"]>();
  const fleetStatus = () => port.call("fleet.status", {});
  // The main machine can take a step (the planner may name it). With a pane controller and a local
  // agents port the overlord runs those steps itself: dispatch lists it as one more online node, task.assign to its
  // own id goes to a local TaskRunner, and the runner's task.* answers loop straight back into the task queue.
  const selfHost = Boolean(ctx.paneController && ctx.agents);
  let selfIdCache = "";
  const selfId = async (): Promise<string> => {
    if (selfIdCache) return selfIdCache;
    const st = (await fleetStatus().catch(() => ({}))) as { node_id?: unknown } | null;
    const hello = (await port.hello().catch(() => undefined)) as { node_id?: string } | undefined;
    selfIdCache = (typeof st?.node_id === "string" && st.node_id) || hello?.node_id || "";
    return selfIdCache;
  };
  const emitLog = ctx.log ?? writeLogLine;
  const notice = ctx.chatApprovals?.notice?.bind(ctx.chatApprovals);
  const selfCardAsks = notice ? cardAskReporter({ notice }) : null;
  const selfSender = {
    async send(kind: string, payload: Record<string, unknown>): Promise<unknown> {
      machineWork.event(kind, payload); // R86: what the main machine's own runner said, for the chat note
      selfCardAsks?.(kind, payload);
      const from = await selfId();
      const r = await consumeTaskEvent({ kind, from, payload }, { queue: cardReportQueue(tasks as never, payload), dispatcher: dispatch.dispatcher, leases: dispatch.leases });
      if (r.applied) void tick();
      else if (r.cancelled) emitLog({ level: "debug", msg: "late report of a cancelled run", kind, from, ...(r.task_id ? { task_id: r.task_id } : {}), reason: r.reason });
      else onError(new Error(`${kind} from the main machine not applied: ${r.reason ?? "unknown"}`));
      return { msg_id: "self" };
    },
  };
  // A mission step runs through the mission runner (ctx.missionRunner, missions.ts) like a minion's: app pane, mission agent turn, findings.
  const smr = selfHost ? ctx.missionRunner : undefined;
  const selfRunner = selfHost
    ? new TaskRunner({ sender: smr ? smr.sender(selfSender) : selfSender, agents: smr ? smr.agents(ctx.agents!) : ctx.agents!, onError, ...(smr ? { storeResult: smr.storeResult() } : {}) })
    : null;
  // Agent Chat to the main machine's own agent carries the fresh note of the steps this machine ran (agent_chat_route.ts self path).
  if (selfRunner) setSelfTaskContext(workContextOf(port));
  const selfAgent = async (): Promise<string | undefined> => {
    const names = (await ctx.agents!.listAgents().catch(() => [])).map((a) => a.agent);
    // The overlord runs as a core account the installer made; a worker.toml profile has no account (the core answers
    // proc: agent "worker" does not exist), so the main machine's steps run on the overlord agent (it has the pane toolset).
    return names.includes("overlord") ? "overlord" : names[0];
  };
  // The main machine's pane controller gets the same trust-mode gate a minion has (spec 012): Operator mode asks before a
  // click, Advisor drafts it. Its modes come from the task body of each step assigned to this node (selfSend) and from
  // mission.mode (wire_trust_overlord push to this node).
  const unwireSelfTrust = selfRunner && ctx.paneController?.setModeGate ? wireTrustMinion({ port, paneController: ctx.paneController, onError, local: true }) : null;
  const selfSend = async (msg: { kind: string; to: string; payload: Record<string, unknown> }): Promise<unknown> => {
    if (selfRunner && msg.to === (await selfId())) {
      if (msg.kind === "task.assign") {
        feedLocalMode("task.assign", msg.payload);
        let p: Record<string, unknown> = msg.payload;
        if (p.agent === undefined) {
          const agent = await selfAgent();
          if (agent) p = { ...p, agent };
        }
        machineWork.assign(p); // R86
        const res = await selfRunner.assign(p);
        if (res === "refused" || res === "invalid") onError(new Error(`task.assign ${String(p.task_id)} ${res} on the main machine (agent ${String(p.agent)})`));
      } else {
        await selfRunner.handle(msg.kind, msg.payload);
      }
      return { msg_id: "self" };
    }
    return port.call("fleet.send", msg);
  };
  const nowFn = ctx.now ?? (() => new Date());
  const book = ctx.cardBook ?? overlordCardBook;
  /** The machine's name in fleet.status, else its node id. */
  const nodeName = async (node_id: string): Promise<string> => {
    try {
      const st = (await fleetStatus()) as { nodes?: Array<{ node_id?: string; name?: string }> } | null;
      return st?.nodes?.find((x) => x.node_id === node_id)?.name || node_id;
    } catch {
      return node_id; // the node id names it
    }
  };
  /** nc3: the owner's one plain line in the mission's chat when a machine dropped out and its task goes out again (missions.ts reads it from the ledger). */
  const sayDropped = async (r: Reclaimed): Promise<void> => {
    const task = taskStore.get(r.task_id);
    if (!task?.mission_id) return;
    const machine = r.claimed_by === (await selfId()) ? "The main machine" : await nodeName(r.claimed_by);
    const payload = { mission_id: task.mission_id, msg_id: `drop:${r.task_id}:${r.run_id}`, from: "mission", text: dropText(machine, task, book.stepOf(r.task_id)), at: nowFn().toISOString() };
    await append([{ kind: "mission_msg" as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" }]);
  };
  const dispatch = new DispatchLoop({
    ...(ctx.now ? { now: ctx.now } : {}),
    queue: tasks as never,
    fleet: { send: selfSend },
    bodyFor: book.bodyFor(taskStore),
    minions: async () => {
      const dir = minionDirectory(await fleetStatus(), hellos);
      const id = selfRunner ? await selfId() : "";
      if (!selfRunner || !id || dir.some((m) => m.node_id === id)) return dir;
      const agents = (await ctx.agents!.listAgents().catch(() => [])).map((a) => ({ agent: a.agent }));
      return [...dir, { node_id: id, online: true, scopes: ["work"], agents }];
    },
  });

  let ticking: Promise<void> | null = null;
  const skipNoted = new Set<string>();
  const dropsToSay: Reclaimed[] = []; // after a restart the step is known only once the ledger was read
  const tick = (): Promise<void> => {
    // A chat watch job's task stays running for the whole watch; its first look ended the minion's lease, so keep it alive here.
    ticking ??= Promise.resolve().then(() => holdWatchLeases(tasks as never, dispatch.leases, nowFn())).then(() => dispatch.tick()).then(
      async (out) => {
        dropsToSay.push(...out.reclaim.reclaimed.filter((r) => r.requeued));
        if (book.ready()) for (const r of dropsToSay.splice(0)) await sayDropped(r).catch(onError);
        // No silent drops (design error rule 1): a refused fleet.send stays visible in the aux log.
        for (const f of out.dispatch.failed) onError(new Error(`task.assign ${f.task_id} to ${f.node_id} failed: ${f.error}`));
        for (const s of out.dispatch.skipped) {
          if (s.reason === BODY_WAIT_REASON || skipNoted.has(s.task_id)) continue; // a card waits a moment for the ledger read after a start
          skipNoted.add(s.task_id);
          onError(new Error(`task ${s.task_id} waits: no online minion fits ${s.assignee}`));
        }
      },
      (err) => onError(err),
    ).finally(() => {
      ticking = null;
    });
    return ticking;
  };

  const unsub = port.subscribe([...MINION_TASK_KINDS, "hello"], (d) => {
    const from = d.from || d.envelope.sender || "";
    if (d.envelope.kind === "hello") {
      if (from) hellos.set(from, helloAgents(d.envelope.payload));
      return;
    }
    void consumeTaskEvent(
      { kind: d.envelope.kind, from, payload: d.envelope.payload },
      { queue: cardReportQueue(tasks as never, d.envelope.payload), dispatcher: dispatch.dispatcher, leases: dispatch.leases },
    ).then((r) => {
      if (r.applied) return tick();
      if (r.cancelled) {
        emitLog({ level: "debug", msg: "late report of a cancelled run", kind: d.envelope.kind, from, ...(r.task_id ? { task_id: r.task_id } : {}), reason: r.reason });
        return undefined;
      }
      onError(new Error(`${d.envelope.kind} from ${from} not applied: ${r.reason ?? "unknown"}`));
      return undefined;
    }, onError);
  });
  // An answer to a card's question: to the minion that asked, or to this machine's own runner. A minion that is not connected
  // is not sent to (the answer would be delivered late, when the owner no longer expects it): nothing is approved.
  ctx.chatApprovals?.setCardAnswer?.(async ({ task_id, node, text, by }) => {
    if (!node) return steerRunner(ctx.missionRunner, { task_id, text, by });
    if (!onlineMinions(await fleetStatus()).some((m) => m.node_id === node)) throw new Error("that machine is not connected right now");
    return port.call("fleet.send", { kind: "task.steer", to: node, payload: { task_id, text, by } });
  });
  // A minion agent's pending approval (terminal command etc.) shows in the overlord's Agent Chat named by
  // the machine. The decision goes back through the canvas approvals route to that node, by request id;
  // a card's question is answered through setCardAnswer above.
  let noticed = Promise.resolve(); // in arrival order: the name lookup must not let a question's end overtake the question
  const unsubMinionApprovals = notice
    ? port.subscribe(["terminal.out"], (d) => {
        const po = d.envelope.payload as { request_id?: unknown; minion_approval?: ApprovalNoticeIn } | null;
        const n = po?.minion_approval;
        const from = d.from || d.envelope.sender || "";
        if (!n || typeof n.request_id !== "string" || !n.request_id || !from) return;
        noticed = noticed.then(async () => {
          const machine = await nodeName(from);
          const what = n.summary || n.label || n.kind || "an action";
          notice({ ...n, node: from, summary: `${machine}: ${what}` });
        }).catch(onError);
      })
    : () => {};
  const fleetmem = wireFleetMemory({ port, role: "overlord", ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}), onError });
  const timer = setInterval(() => void tick(), ctx.tickMs ?? DEFAULT_TICK_MS);
  timer.unref?.();

  const handlers: Record<string, Handler> = { ...fleetTaskHandlers(tasks) };
  let missions: Missions | undefined;
  let missionStore: MissionStore | undefined;
  let plan: FleetHandle["plan"];
  if (config.mission.enabled) {
    missionStore = new MissionStore(dbPath(ctx.stateDir, "mission.db"));
    missions = new Missions({ store: missionStore, append });
    const deps = { missions: missions as never, fleetStatus };
    Object.assign(handlers, missionHandlers(missions), planToolHandlers(deps), fanoutHandlers({ ...deps, tasks }));
    const runTurn = ctx.runTurn;
    if (runTurn) plan = (mission_id) => planMission({ ...deps, runTurn }, mission_id);
  }

  return {
    role: "overlord",
    handlers,
    tasks,
    dispatch,
    missions,
    tick,
    ...(plan ? { plan } : {}),
    async close() {
      clearInterval(timer);
      unsub();
      unsubMinionApprovals();
      await unwireSelfTrust?.();
      if (selfRunner) setSelfTaskContext(null);
      await fleetmem.dispose();
      await ticking;
      taskStore.db.close();
      missionStore?.db.close();
    },
  };
}

/** Minion task kinds sent to the overlord and the ledger kind the minion records for each (work is ledger first). */
export const MINION_LEDGER_KIND: Readonly<Record<string, LedgerAppendEventInput["kind"]>> = {
  "task.claim": "task_claimed",
  "task.progress": "task_progress",
  "task.result": "task_result",
  "task.blocked": "task_blocked",
};

/**
 * Flow 6.2 "work is ledger events first": each task.* a minion sends is first a task_* event on its own ledger, with
 * mission_id for a mission task (docs/e2e009.md S2: task_claimed with mission_id on the minion's ledger), then
 * fleet.send. `missionOf` (task_id -> mission_id, filled from task.assign) covers payloads that carry no mission_id.
 * Every minion sender of task.* goes through this (the TaskRunner and the mission runner in missions.ts).
 */
export function ledgerFirstSender(
  port: Pick<FleetCorePort, "call" | "ledgerAppend">,
  onError: (err: unknown) => void,
  missionOf: Map<string, string> = new Map(),
): { send(kind: string, payload: Record<string, unknown>): Promise<unknown> } {
  return {
    async send(kind, payload) {
      const ledgerKind = MINION_LEDGER_KIND[kind];
      const task_id = typeof payload.task_id === "string" ? payload.task_id : "";
      if (ledgerKind) {
        const mission_id = typeof payload.mission_id === "string" ? payload.mission_id : missionOf.get(task_id);
        try {
          await port.ledgerAppend([
            { kind: ledgerKind, sensitivity: "internal", payload: { ...payload, ...(mission_id ? { mission_id } : {}), at: new Date().toISOString() } },
          ]);
        } catch (err) {
          onError(err);
        }
        if (kind === "task.result" || kind === "task.blocked") missionOf.delete(task_id);
      }
      return port.call("fleet.send", { kind, payload });
    },
  };
}

/**
 * A minion sender whose task.* lines (progress, result, block) are also kept in this machine's work recorder (machineWork) for
 * the chat note and the minion page's step lines, then sent on. Both minion senders go through it: the TaskRunner's (startMinion below)
 * and the mission runner's step lines (missions.ts startMinion). The main machine's self sender records them itself.
 */
export function workNoteSender<S extends { send(kind: string, payload: Record<string, unknown>): Promise<unknown> }>(inner: S): { send(kind: string, payload: Record<string, unknown>): Promise<unknown> } {
  return { send: (kind, payload) => (machineWork.event(kind, payload), minionCardAsks?.(kind, payload), inner.send(kind, payload)) };
}

/** A minion's card questions as chat approvals, while its fleet services run (startMinion). Both of its workNoteSenders feed it. */
let minionCardAsks: ReturnType<typeof cardAskReporter> | null = null;

function steerRunner(mr: FleetContext["missionRunner"], p: { task_id: string; text: string; by: string }): Promise<unknown> {
  if (!mr?.steer) return Promise.reject(new Error("no mission runner is running on this machine"));
  return mr.steer(p);
}

function startMinion(ctx: FleetContext, port: FleetCorePort, role: string, auxToml: AuxToml, onError: (err: unknown) => void): FleetHandle {
  const config = fleetConfigFromAux(auxToml, role);
  const mr = ctx.missionRunner;
  const agents = mr ? mr.agents(ctx.agents ?? noAgents) : (ctx.agents ?? noAgents);
  // mission_id of each held task (task.assign carries it; task.claim/progress/result/blocked payloads do not).
  const missionOf = new Map<string, string>();
  const ledgerBase = ledgerFirstSender(port, onError, missionOf);
  // What the runner says about each task (progress, result, block with its plain reason) is also kept for the chat note.
  const ledgerSender = workNoteSender(ledgerBase);
  const sender = mr ? mr.sender(ledgerSender) : ledgerSender;
  const runner = new TaskRunner({ sender, agents, onError, ...(mr ? { storeResult: mr.storeResult() } : {}) });
  // A task.assign for a named minion carries no agent (send.ts resolveAssignee): it runs on the node's default
  // agent, `[fleet] agent` in aux.toml, else the first local agent.
  const defaultAgent = (): Promise<string | undefined> => nodeDefaultAgent({ listAgents: () => agents.listAgents(), onError, ...(config.agent ? { configAgent: config.agent } : {}) });
  const intake = async (payload: unknown): Promise<void> => {
    machineWork.assign(payload); // R86
    let p = payload;
    if (p && typeof p === "object" && !Array.isArray(p)) {
      const o = p as Record<string, unknown>;
      if (typeof o.task_id === "string" && typeof o.mission_id === "string" && o.mission_id) missionOf.set(o.task_id, o.mission_id);
      if (o.agent === undefined) {
        const agent = await defaultAgent();
        if (agent) p = { ...o, agent };
      }
    }
    const res = await runner.assign(p);
    if (res === "refused" || res === "invalid") {
      onError(new Error(`task.assign ${String((p as { task_id?: unknown })?.task_id)} ${res} (agent ${String((p as { agent?: unknown })?.agent)})`));
    }
  };
  // spec 013: the updater drains the intake through this handle (pause holds new task.assign until resume).
  let paused = false;
  const held: unknown[] = [];
  const assigned = new Set<string>();
  const intakeHandle = {
    pause: () => void (paused = true),
    resume: () => {
      paused = false;
      for (const p of held.splice(0)) intake(p).catch(onError);
    },
    running: () => [...assigned].filter((id) => ["queued", "running"].includes(runner.state(id) ?? "")).length,
  };
  const unsubTasks = port.subscribe(["task.assign", "task.cancel", "task.steer"], (d) => {
    if (d.envelope.kind === "task.assign" && paused) {
      held.push(d.envelope.payload);
      return;
    }
    const id = (d.envelope.payload as { task_id?: unknown } | null)?.task_id;
    if (d.envelope.kind === "task.assign" && typeof id === "string") assigned.add(id);
    const work = d.envelope.kind === "task.assign" ? intake(d.envelope.payload) : runner.handle(d.envelope.kind, d.envelope.payload);
    work.catch(onError);
  });
  // Spec 011 wiring: fleet memory, change proposals and the skill adopter.
  const fleetmem = wireFleetMemory({ port, ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}), onError });
  const busHandlers: Record<string, (agent: string, params: unknown) => Promise<unknown>> = {};
  const unwireChanges = wireChangesMinion({
    port,
    fleetmem,
    config: auxToml.changes,
    onError,
    // Skill adopter: every minion installs a rolled-out skill into its agent's home skills dir (<agentHome>/skills,
    // where the SkillStore loads from): `[fleet] agent`, else the first local agent. Resolved on first adoption.
    ...(ctx.core
      ? {
          skillsDir: async () => {
            const agent = await defaultAgent();
            return agent ? path.join(await resolveAgentHome(ctx.core!, agent), "skills") : undefined;
          },
        }
      : {}),
    registerBus: (method, fn) => {
      busHandlers[method] = fn;
    },
  });
  const unwireTrust = wireTrustMinion({ port, paneController: ctx.paneController, onError });
  const unwireTail = wireTailMinion({ port, intake: intakeHandle, config: auxToml.tail, onError, ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}) }); // spec 013 T183
  const unwireUi = wireUiMinion({ port, auxToml, agent: defaultAgent, onError, taskContext: workContextOf(port), ...(ctx.agents ? { chatTurn: async (r: { agent: string; prompt: string; session_id: string }) => (await ctx.agents!.runTurn({ agent: r.agent, text: r.prompt, session_id: r.session_id } as never)).text ?? "", chatCancel: async (r: { agent: string; session_id: string }) => ctx.agents!.cancelTurn(r.agent, r.session_id) } : {}), ...(ctx.chatApprovals ? { approvals: ctx.chatApprovals } : {}), panes: () => (ctx.paneController?.open && ctx.paneController.close ? (ctx.paneController as import("../../mission/src/openapp/minion.ts").OpenAppPanes) : null) }); // spec 015 T192 (T212 fills)
  const notice = ctx.chatApprovals?.notice?.bind(ctx.chatApprovals);
  const cardAsks = notice ? cardAskReporter({ notice }) : null;
  if (cardAsks) minionCardAsks = cardAsks;
  ctx.chatApprovals?.setCardAnswer?.(({ task_id, text, by }) => steerRunner(mr, { task_id, text, by }));
  // Every approval this minion's agents wait on (a terminal command, a pane action, a card's question) is also sent to the overlord's chat.
  const unsubApprovalFwd = ctx.chatApprovals
    ? ctx.chatApprovals.subscribe((n) => {
        void port
          .call("fleet.send", { kind: "terminal.out", payload: { request_id: `minion_approval_${n.request_id}_${n.state}`, exit_code: 0, output: "", truncated: false, decision: "permit", minion_approval: n } })
          .catch(onError);
      })
    : () => {};
  const src: LogSource = ctx.logSource ?? new LogRing();
  const unsubLog = attachLogTail(
    {
      subscribe: (kinds, cb) =>
        port.subscribe(kinds, (d) => cb({ header: { corr_id: d.envelope.corr_id, kind: d.envelope.kind }, body: d.envelope.payload })),
      reply: (corrId: string, payload: LogTailReply) => port.reply(corrId, payload),
    },
    createLogTailHandler(src),
    onError,
  );
  return {
    role,
    handlers: {},
    runner,
    busHandlers,
    tick: async () => {},
    async close() {
      unsubTasks();
      unsubApprovalFwd();
      if (minionCardAsks === cardAsks) minionCardAsks = null;
      unsubLog();
      runner.close();
      await unwireChanges();
      await unwireTrust();
      await unwireTail();
      await unwireUi();
      await fleetmem.dispose();
    },
  };
}

// ---- real core adapter ------------------------------------------------------------------------------------------

function rpcLine(method: string, params: unknown): string {
  const id = randomUUID();
  // A request_id the caller names in params is its own (term.run records its ledger result under it): keep it; the
  // top-level request_id stays this call's transport idempotency key.
  const named = (params as { request_id?: unknown } | null | undefined)?.request_id;
  const p =
    params && typeof params === "object" && !Array.isArray(params)
      ? { ...(params as object), request_id: typeof named === "string" && named.trim() !== "" ? named : id }
      : params;
  return `${JSON.stringify({ jsonrpc: "2.0", id, request_id: id, method, params: p })}\n`;
}

function rpcError(method: string, msg: { error?: { message?: string; data?: { code?: string; message?: string } } }): Error {
  const e = new Error(msg.error?.data?.message || msg.error?.message || `${method} failed`) as Error & { code?: string };
  e.code = msg.error?.data?.code ?? "E_INTERNAL";
  return e;
}

/** Calls and fleet.subscribe streams on the local core socket, one connection each (as panes.ts SocketCoreApi). */
export function socketFleetCore(
  core: CoreClient,
  onError?: (err: unknown) => void,
  opts: { initialBackoffMs?: number; maxBackoffMs?: number; onLink?: (state: "down" | "up") => void } = {},
): FleetCorePort {
  const endpoint = core.endpoint;
  const call = <T>(method: string, params?: unknown): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      const socket = net.createConnection({ path: endpoint });
      let buf = "";
      let done = false;
      const finish = (err: unknown, res?: T) => {
        if (done) return;
        done = true;
        socket.destroy();
        if (err) reject(err);
        else resolve(res as T);
      };
      socket.on("error", (err) => finish(err));
      socket.on("close", () => finish(new Error(`${method}: core socket closed`)));
      socket.on("connect", () => socket.write(rpcLine(method, params ?? {})));
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const nl = buf.indexOf("\n");
        if (nl < 0) return;
        try {
          const msg = JSON.parse(buf.slice(0, nl));
          if (msg.error) finish(rpcError(method, msg));
          else finish(undefined, msg.result as T);
        } catch (err) {
          finish(err);
        }
      });
    });
  return {
    hello: () => core.hello({ api: ["core.v1"] }, { timeoutMs: 1000 }).then((h) => ({ role: h.role || "minion", ...(typeof h.node_id === "string" && h.node_id ? { node_id: h.node_id } : {}) })),
    call,
    ledgerAppend: (events) => core.ledgerAppend(events),
    // The core has no aux-side reply call for O2M requests yet (schema/v1/core-api.json); live.reply is the
    // pane equivalent. Tried as fleet.reply so a later core card can add it without an aux change.
    reply: (corrId, payload) => call<void>("fleet.reply", { corr_id: corrId, payload }).then(() => {}),
    subscribe(kinds, cb) {
      // The stream is one socket to the core. When the core restarts alone that socket closes, and
      // before this nothing opened it again, so a minion stopped getting task.assign/cancel until aux restarted.
      // Now a close or error brings it back with the heartbeat's backoff (node.ts computeBackoffMs). One failed
      // outage reports one error and one "down"/"up" pair to onLink, not a line per failed try.
      let stopped = false;
      let socket: net.Socket | null = null;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let failures = 0;
      let down = false;
      const goDown = (err?: unknown): void => {
        if (stopped) return;
        failures += 1;
        if (!down) {
          down = true;
          if (err !== undefined) onError?.(err);
          opts.onLink?.("down");
        }
        if (timer) return;
        timer = setTimeout(() => {
          timer = null;
          open();
        }, computeBackoffMs(failures, opts.initialBackoffMs, opts.maxBackoffMs));
        timer.unref?.();
      };
      const open = (): void => {
        if (stopped) return;
        const sock = net.createConnection({ path: endpoint });
        socket = sock;
        let buf = "";
        let acked = false;
        let ended = false;
        const lost = (err?: unknown): void => {
          if (ended || socket !== sock) return;
          ended = true;
          sock.destroy();
          goDown(err);
        };
        sock.on("error", (err) => lost(err));
        sock.on("close", () => lost());
        sock.on("connect", () => sock.write(rpcLine("fleet.subscribe", { kinds })));
        sock.on("data", (chunk) => {
          buf += chunk.toString("utf8");
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line) continue;
            try {
              const msg = JSON.parse(line);
              if (!acked) {
                acked = true;
                if (msg.error) {
                  onError?.(rpcError("fleet.subscribe", msg));
                  lost();
                  return;
                }
                failures = 0;
                if (down) {
                  down = false;
                  opts.onLink?.("up");
                }
                continue;
              }
              if (msg?.envelope?.kind) cb(msg as FleetDelivery);
            } catch (err) {
              onError?.(err);
            }
          }
        });
      };
      open();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        timer = null;
        socket?.destroy();
      };
    },
  };
}

/**
 * wraps an error logger so it says nothing once shutdown began. Calls to a core that is already going
 * down fail with "read EPIPE" and the like; during a restart that was ten lines of noise (test A23).
 */
export function quietWhileStopping(isStopping: () => boolean, log: (err: unknown) => void): (err: unknown) => void {
  return (err) => {
    if (!isStopping()) log(err);
  };
}

export { LOG_TAIL_KIND };
