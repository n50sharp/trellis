// Mission services of the aux node (specs/009-missions/tasks.md O9d hook startMissions, O10a).
// Specification references:
// - specs/009-missions/spec.md design decisions 1 (state machine on the overlord, driven by ledger events), 2 (the app
//   of a task is an origin in the task, never a fixed app), 3 (mission_finding, task.steer as the E28 steer), 5 and 7
//   (kanban/chat are read-side projections served under /mission/api/*), 10 (failures end visible)
// - specs/009-missions/tasks.md sprint 10 wave 0 (API shapes) and waves 1-2
//
// On a minion: the mission runner registered on the process-wide onTask hook, the O2M `task.steer`
// subscription applied by the runner, and the `mission.finding` tool (handlers["mission.finding"]) bound to the
// running mission task. On the overlord ([mission] enabled): the findings consumer, the kanban projection,
// the chat, the goal judge and the degraded pass, all fed by one ledger.read cursor; handle.http()
// answers /mission/api/<id>/kanban, /mission/api/kanban, /mission/api/stream, chat and confirm/override.
// [mission] apps (aux.toml) lists the origins a mission task may open on this node by default; empty by default.
// Mission cards (docs/v1.3.0/mission-cards-design.md 2.5 point 2 and 8.3, MC7 S4a): on the overlord a card task's task_result in
// review goes through the card lane (mission/src/card/accept.ts): accepted then done, returned and re-issued once with the
// failed gates as notes, the owner's question in that mission's chat (Retry / Accept / Stop), or blocked gate_unmet (Supervisor).

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";

import type { CoreClient, LedgerAppendEventInput } from "@trellis/aux-sdk";
import { CardLane, cardAnswerWord, type CardBook } from "../../mission/src/card/accept.ts";
import { isDropEvent } from "../../mission/src/plan/resume.ts";
import { onTask, type TaskContext, type TaskHook } from "../../fleet/src/minion/index.ts";
import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import {
  MissionStore,
  Missions,
  type AppHost,
  type AskSkills,
  type FindingContext,
  type FindingPane,
  type LedgerEventLike,
  type MissionAgentPort,
  type MissionRunner,
  type MissionWebService,
  type RunTurnFn,
  type StepPort,
  type StepResult,
  type TaskSteer,
} from "../../mission/src/index.ts";
import { parseStaleAfterS } from "../../mission/src/runner/fresh.ts";
import { createMissionRunner } from "../../mission/src/runner/index.ts";
import { nodeContextMeter } from "../../mission/src/web/context_meter.ts";
import { FindingsConsumer, findingToolHandlers } from "../../mission/src/findings/index.ts";
import { isDesktopPaneId } from "../../mission/src/openapp/minion.ts";
import { KanbanProjection } from "../../mission/src/kanban/project.ts";
import { createKanbanHandler, type KanbanHandler } from "../../mission/src/kanban/api.ts";
import { handleChatHttp, type MissionChat } from "../../mission/src/chat/api.ts";
import { setLocalSteer } from "../../mission/src/chat/minion_agents.ts";
import { handleJudgeHttp, type GoalJudge } from "../../mission/src/judge/index.ts";
import { createOps } from "../../mission/src/ops/index.ts";
import { cleanupStore, setCleanupMinion } from "./cleanup_hook.ts";
import { minionCanvas } from "../../mission/src/canvasstate/minion.ts";
import { emitPaneUse, setPaneUseMission } from "./pane_canvas.ts";
import { cleanupBusHandlers, createCleanupMinion, createNodeCleanup, type NodeCleanup, type NodePane } from "../../mission/src/cleanup/index.ts";
import { loadAuxToml, originOfHttpUrl, type AuxToml } from "./config.ts";
import { wireTrustOverlord } from "./wire_trust_overlord.ts";
import { onMissionEnded, onMissionMode } from "./wire_trust_minion.ts";
import { startBackupSchedule, wireTailOverlord, type BackupClock } from "./wire_tail_overlord.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";
import { wireNotify } from "./wire_notify.ts";
import { wireVoiceOverlord } from "./wire_voice.ts";
import { nodeLearnSkillCard, nodeStepPort } from "./wire_learn.ts";
import { createMissionHandler } from "../../mission/src/web/routes.ts";
import type { MissionRequestHandler } from "../../canvas/src/server/index.ts";
import { ledgerFirstSender, overlordCardBook, socketFleetCore, workNoteSender, type FleetCorePort } from "./fleet.ts";
import { handlePlannerHttp } from "../../mission/src/learn/plan_journal_http.ts";
import { nodeMemoryHttp } from "../../mission/src/memory/memory_http.ts";
import { nodeDesktopAppsHttp } from "./desktop_apps_http.ts";
import { createOverlordGaps, createOverlordPlan, type OverlordBase } from "./overlord_plan.ts";
import { createOverlordJudge } from "./overlord_judge.ts";
import { chatTasksOf, createMissionScan, createOverlordChat } from "./overlord_chat.ts";
import { bindOverlordCleanup, createOverlordWeb, createStepTabs } from "./overlord_web.ts";

/** One ledger event as ledger.read returns it (the fields the projections read). */
export interface MissionLedgerEvent {
  seq: number;
  event_id: string;
  kind: string;
  ts?: string;
  node_id?: string;
  payload?: unknown;
  /** 1: replicated from a minion's ledger (seq is the minion's own). */
  imported?: number;
  /** Arrival order of an imported event on the overlord (ledger.read filter.imported). */
  import_seq?: number;
}

/** FleetCorePort plus ledger.read: everything the mission services need from the core. */
export interface MissionsCorePort extends FleetCorePort {
  /** This node's own events from seq from_seq. */
  ledgerRead(from_seq: number, limit: number, kinds?: readonly string[]): Promise<MissionLedgerEvent[]>;
  /** Overlord: events replicated from minions, in arrival order from import_seq (core ledger.read filter.imported). */
  ledgerReadImported?(from_import_seq: number, limit: number, kinds?: readonly string[]): Promise<MissionLedgerEvent[]>;
}



/** `report:<mission>` (run 1) or `report:<mission>:<run>` -> the mission id (the sets of already posted reports are trimmed by mission). */
export function reportMissionOf(msgId: string): string {
  return msgId.replace(/^report:/, "").replace(/:\d+$/, "");
}

/**
 * Kinds of a minion's replicated ledger the overlord projections skip: the overlord's E31 queue records its
 * own task_* from the minion's task.* messages (the authority for task state); the minion's copies arrive
 * later and would move a card back (a stale task_progress after the task_result).
 */
export function skipImported(kind: string): boolean {
  // change_*: the overlord intake records its own change_proposed (with the mission and waiting task) and decides.
  return kind.startsWith("task_") || kind.startsWith("change_");
}

export interface MissionsContext {
  core: CoreClient | null;
  configDir?: string;
  auxToml?: AuxToml;
  stateDir?: string;
  onError?: (err: unknown) => void;
  /** Structured log sink (defaults to writeLogLine on stderr). */
  log?: (entry: { level: "debug" | "info" | "warn" | "error"; msg: string; [k: string]: unknown }) => void;
  /** Overrides the socket adapter around `core` (tests). */
  missionsCore?: MissionsCorePort;
  /** Minion: opens a task's app (A10 web pane / E16-S08 desktop). Default refuses, so the task blocks app_crash. */
  appHost?: AppHost;
  /** A mission step starts its turn on this node: the owner's attached tabs join its mission now (wire_services.ts bindBrowserTabMission). */
  onStepStart?: (mission: { id: string; name: string }) => Promise<void> | void;
  /** Overlord: its own A10 pane controller, so the owner's Open app on the main machine opens a pane here. */
  localPanes?: import("../../mission/src/openapp/minion.ts").OpenAppPanes | null;
  /** Test seam: the clock and timers of the daily backup schedule (every role runs it). */
  backupClock?: BackupClock;
  /** How long the overlord waits for a minion's clean-up answer (default 15 s; tests shorten it). */
  cleanupTimeoutMs?: number;
  /** How long a chat may be marked working before it counts as stuck (default 30 minutes; tests shorten it). */
  chatTurnLimitMs?: number;
  /** Overlord: its own Windows desktop (a getter), so the owner's Open app can start a desktop app on the main machine. */
  localDesktop?: () => import("../../mission/src/openapp/minion.ts").OpenAppDesktop | null | undefined;
  /** The tabs the owner attached from his own Chrome on this node (browser extension); Agent Chat lists them. */
  browserTabs?: () => Array<{ pane_id: string; app: string; url: string; title: string }>;
  /** Overlord: the approvals Agent Chat shows (own panes announce here; minion panes forward their notices). */
  chatApprovals?: import("../../mission/src/assist/index.ts").ChatApprovals;
  /** Overlord: owner turns (agent_control.ts), so helper turns wrap native pane actions as the owner's and report them back. */
  ownerTurns?: Pick<import("../../pane/src/index.ts").OwnerTurns, "begin">;
  /** Minion: mission agent turns (used by a TaskRunner wrapped with runner.agents()). */
  missionAgent?: MissionAgentPort;
  /** Minion: how a planned once step runs and is confirmed (default: this node's learning service, wire_learn.ts nodeStepPort). */
  missionSteps?: StepPort;
  /** Overlord: overrides how another machine is asked for its learned skills of an app (tests). Absent: the fleet channel (plan/skills_remote.ts, terminal.run cleanup_op op skills). */
  minionSkills?: AskSkills;
  /** Overlord: how long planning waits for a machine's answer about its learned skills (default 3.5 s; a silent machine is left out; tests shorten it). */
  abilitiesTimeoutMs?: number;
  /** Minion: pane frames and text for mission.finding evidence. */
  pane?: FindingPane;
  /** Overlord: runs the goal judgement turn when a mission reaches judging. */
  runTurn?: RunTurnFn;
  /** Agent Chat's /stop, /steer and /btw on the live assist agent (mission/src/assist/control.ts assistControlFromTurns). */
  assistControl?: import("../../mission/src/assist/assist.ts").AssistControl;
  /** Overlord ledger poll and degraded tick (default 1 s). */
  pollMs?: number;
  /** Overlord: the card book the dispatch loop (fleet.ts) reads at send time (default: overlordCardBook). */
  cardBook?: CardBook;
}

/**
 * How the overlord asks a machine for its learned skills of an app, for the planner's app card. The main
 * machine answers from its own learning service; another machine through `remote` when the node has one. No way to ask = no answer
 * (the planner then plans without skill names for that machine, as before).
 */
export function overlordAskSkills(d: {
  isSelf: (node: string) => boolean | Promise<boolean>;
  local: (app: string) => ReturnType<typeof nodeLearnSkillCard>;
  remote?: AskSkills;
}): AskSkills {
  return async (node, app) => {
    if (await d.isSelf(node)) return { skills: await d.local(app) };
    if (!d.remote) throw new Error(`no way to ask ${node} for its skills`);
    return d.remote(node, app);
  };
}

export interface MissionsConfig {
  mission: { enabled: boolean; apps: string[] };
}

export type Handler = (params: unknown) => Promise<unknown>;

export interface MissionsHandle {
  role: string;
  /** Minion: mission.finding. */
  handlers: Record<string, Handler>;
  runner?: MissionRunner;
  /** Minion: the hook registered on onTask (the runner hook plus the finding context). */
  hook?: TaskHook;
  consumer?: FindingsConsumer;
  kanban?: KanbanHandler;
  chat?: MissionChat;
  judge?: GoalJudge;
  /** Overlord: serves the kanban, chat and judge routes; false when the path is not one of them. */
  http?(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
  /** Agent bus handlers `cleanup.list` / `cleanup.clean` (the agent tool `cleanup`); the node merges them into its bus handlers. */
  busHandlers?: Record<string, (agent: string, params: unknown) => Promise<unknown>>;
  /** This node's leftovers finder, service and sweeper. */
  cleanup?: NodeCleanup;
  /** Overlord: the real service behind the /mission/ web router (list, create, plan, plan edit, start). */
  web?: MissionWebService;
  /** Overlord: reads new ledger events into every projection. */
  poll(): Promise<void>;
  /** Overlord: the missions whose chat lines and board are in memory right now. */
  held?(): { chat: string[]; kanban: string[] };
  /** Overlord: one offline-minion pass (degraded tasks, blocked missions). */
  degradedTick(): Promise<void>;
  close(): Promise<void>;
}

export const DEFAULT_POLL_MS = 1_000;
/** The overlord's poll while no mission runs (and no rerun was asked). */
export const IDLE_POLL_MS = 5_000;
/** How long the poll stays at the fast rate after a mission or rerun event (a mission's first task claim may come a moment later). */
const HOT_MS = 30_000;
const HOT_KINDS = new Set(["mission_created", "mission_state_change", "mission_rerun_requested"]);
export const READ_BATCH = 500;

/** Whether a mission may open `url`: any http(s) website (owner 2026-11-24: no approved-site list). */
export function originAllowed(url: string): boolean {
  return originOfHttpUrl(url) !== null;
}

function missionsConfigFromAux(aux: AuxToml, role: string): MissionsConfig {
  return { mission: { enabled: aux.mission.enabled ?? role === "overlord", apps: aux.mission.apps } };
}

/** `[mission] enabled` (default true on the overlord) and `[mission] apps` (origins; default empty) from aux.toml. */
export function loadMissionsConfig(configDir: string | undefined, role: string): MissionsConfig {
  return missionsConfigFromAux(loadAuxToml(configDir), role);
}

export async function startMissions(ctx: MissionsContext): Promise<MissionsHandle | void> {
  const port = ctx.missionsCore ?? (ctx.core ? socketMissionsCore(ctx.core, ctx.onError) : null);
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
  const config = missionsConfigFromAux(auxToml, role);
  return role === "overlord" ? startOverlord(ctx, port, config, auxToml, onError) : startMinion(ctx, port, role, config, auxToml, onError);
}

function dbPath(stateDir: string | undefined, name: string): string {
  if (!stateDir) return ":memory:";
  fs.mkdirSync(stateDir, { recursive: true });
  return path.join(stateDir, name);
}

const noHost: AppHost = {
  open: async () => {
    throw new Error("no app host wired for mission tasks on this node");
  },
  close: async () => {},
};

/**
 * The step port with a `snap` added when this node can take a frame of a pane (watchPaneOf): a watch step keeps a small picture at its
 * start, on each target change and at its end. A port that already has its own snap, or a node with no pane frames, is returned as it is.
 */
export function withWatchPictures(base: StepPort, pane: { frame(paneId: string): Promise<Uint8Array | null> } | undefined, store: (jpeg: Uint8Array) => Promise<string>): StepPort {
  if (base.snap || !pane) return base;
  return {
    ...base,
    snap: async (paneId) => {
      const frame = await pane.frame(paneId);
      return frame && frame.length > 0 ? store(frame) : undefined;
    },
  };
}

/**
 * The pane source of a REAL node, for MissionsContext.pane (wire_services.ts sets it). Its frame comes from the node's pane
 * controller (a web pane: a screenshot taken for the agent that owns the pane) or its Windows desktop (a window Open app started: pane id
 * desktop:<id>); its snapshot text from the controller (a desktop window gives no page text). A failed shot gives no picture, never an
 * error to the watch. Undefined when the node has neither panes nor a desktop.
 */
export function nodeFindingPane(localPanes: MissionsContext["localPanes"], localDesktop: MissionsContext["localDesktop"]): FindingPane | undefined {
  const ctl = localPanes as unknown as {
    get?(id: string): { ev?: { agentId?: string } } | undefined;
    act?(id: string, agent: string, req: { kind: string }): Promise<{ ok?: boolean; screenshot?: { base64?: string } }>;
    snapshot?(id: string, agent: string, opts?: { full?: boolean }): Promise<{ text: string }>;
  } | null | undefined;
  if (!ctl && !localDesktop) return undefined;
  return {
    snapshot: async (paneId) => {
      const agent = ctl?.get?.(paneId)?.ev?.agentId;
      if (isDesktopPaneId(paneId) || !agent || !ctl?.snapshot) return { text: "" };
      return { text: (await ctl.snapshot(paneId, agent)).text };
    },
    frame: async (paneId) => {
      try {
        let b64: string | undefined;
        if (isDesktopPaneId(paneId)) {
          const d = localDesktop?.() as unknown as { shot?(id: string): Promise<{ jpeg?: string }> } | null | undefined;
          b64 = (await d?.shot?.(paneId))?.jpeg;
        } else {
          const agent = ctl?.get?.(paneId)?.ev?.agentId;
          if (!agent || !ctl?.act) return null;
          const r = await ctl.act(paneId, agent, { kind: "screenshot" });
          b64 = r.ok === false ? undefined : r.screenshot?.base64;
        }
        if (!b64) return null;
        const bytes = new Uint8Array(Buffer.from(b64, "base64"));
        return bytes.length > 0 ? bytes : null;
      } catch {
        return null;
      }
    },
  };
}

/** The pane source a watch step takes its pictures from: ctx.pane (wire_services sets it), else what the node's own panes and desktop give. */
export function watchPaneOf(ctx: Pick<MissionsContext, "pane" | "localPanes" | "localDesktop">): FindingPane | undefined {
  return ctx.pane ?? nodeFindingPane(ctx.localPanes, ctx.localDesktop);
}

const noAgent: MissionAgentPort = {
  runTurn: async () => ({ stop_reason: "error", detail: "no mission agent wired on this node" }),
};


// ---- minion -----------------------------------------------------------------------------------------------------

/** This node's mission runner, its onTask hook, the finding tool and a task cancel (localMissionRunner). */
export interface LocalMissionRunner {
  runner: MissionRunner;
  hook: TaskHook;
  handlers: Record<string, Handler>;
  cancelTask: (taskId: string, reason?: string) => Promise<void>;
  stop: () => void;
}

/**
 * The mission runner of this node with its onTask hook and the finding tool context. A minion runs its mission
 * tasks with it; the overlord uses it for the steps assigned to the main machine (its own TaskRunner, fleet.ts).
 * `sender` carries the runner's task.progress and steer answers.
 */
function localMissionRunner(
  ctx: MissionsContext,
  port: MissionsCorePort,
  config: MissionsConfig,
  onError: (err: unknown) => void,
  sender: { send(kind: string, payload: Record<string, unknown>): Promise<unknown> },
  onStepResults?: (missionId: string, taskId: string, stepResults: StepResult[]) => void,
  stepTabs?: ReturnType<typeof createStepTabs>,
): LocalMissionRunner {
  /** Stores bytes as a blob on the core; the sha256:<hex> ref. */
  const putBlob = async (content_type: string, bytes: Uint8Array): Promise<string> => {
    const r = await port.call<{ sha256?: string }>("blob.put", { content_type, encoding: "base64", data: Buffer.from(bytes).toString("base64") });
    if (!r?.sha256) throw new Error("blob.put returned no hash");
    return r.sha256.startsWith("sha256:") ? r.sha256 : `sha256:${r.sha256}`;
  };
  const runner = createMissionRunner({
    // A step the check did not confirm keeps its recording until the owner answers ("step 4 worked" keeps it as a skill)
    holdLearnForOwner: true,
    host: ctx.appHost ?? noHost,
    agent: ctx.missionAgent ?? noAgent,
    allowOrigin: (origin) => originOfHttpUrl(origin) !== null,
    storeBlob: (text) => putBlob("application/json", Buffer.from(text, "utf8")),
    // Steer answers and step progress of mission tasks are task.* too: ledger first, as the TaskRunner's (fleet.ts).
    sender,
    onError,
    // A watch's data older than this many seconds is not live (KHEIRA_STALE_AFTER_S; default 300)
    ...(parseStaleAfterS(process.env["KHEIRA_STALE_AFTER_S"]) !== undefined ? { staleAfterS: parseStaleAfterS(process.env["KHEIRA_STALE_AFTER_S"])! } : {}),
    ...(ctx.onStepStart ? { onStepStart: ctx.onStepStart } : {}),
    // A step starting on its pane puts that pane on the mission's canvas (main machine) and on this machine's minion page canvas
    onPaneUse: (e) => emitPaneUse(e),
    // The pause between plan steps (KHEIRA_STEP_PAUSE_MS; default 3000, 0 = none)
    ...(/^\d+$/.test(process.env["KHEIRA_STEP_PAUSE_MS"] ?? "") ? { stepPauseMs: Number(process.env["KHEIRA_STEP_PAUSE_MS"]) } : {}),
    // Context usage and compaction count from the node's meter for rollover at brief() time
    contextUsage: (session_id) => nodeContextMeter().sessionUsage(session_id),
    compactions: (session_id) => nodeContextMeter().compactions(session_id),
    // A plan's once steps run one by one (skill, direct way, agent on the page) with their done-when checked from page structure
    // The port reads this node's ledger, so a stuck step's extra try gets the mission's recommendation lines
    // ...and a timed watch step keeps a small picture (a stored frame of the pane) at its start, on each target change and at its end
    steps: withWatchPictures(ctx.missionSteps ?? nodeStepPort(port), watchPaneOf(ctx), (jpeg) => putBlob("image/jpeg", jpeg)),
  });

  // Capture step_results from local tasks (selfRunner -> selfSender -> consumeTaskEvent drops step_results before the ledger).
  if (onStepResults) {
    const origSender = runner.sender.bind(runner);
    runner.sender = (inner) =>
      origSender({
        send: async (kind, payload) => {
          if (
            (kind === "task.result" || kind === "task.blocked") &&
            typeof payload["task_id"] === "string" &&
            typeof payload["mission_id"] === "string" &&
            Array.isArray(payload["step_results"])
          ) {
            onStepResults(payload["mission_id"], payload["task_id"], payload["step_results"] as StepResult[]);
          }
          return inner.send(kind, payload);
        },
      });
  }

  // Capture the inner AgentsPort's cancelTurn when startFleet wraps it, so archiving a running mission can cancel
  // steps running on the overlord's own TaskRunner (fleet.ts selfSend does not subscribe to task.cancel on the bus).
  const findRunning = (session_id: string): FindingContext | undefined => {
    const direct = running.get(session_id);
    if (direct) return direct;
    for (const fc of running.values()) {
      if (runner.missionSession(fc.mission_id).id === session_id) return fc;
    }
    return undefined;
  };
  let cancelLocalTurn: ((agent: string, session_id: string) => Promise<void>) | null = null;
  const origAgents = runner.agents.bind(runner);
  runner.agents = (inner) => {
    cancelLocalTurn = (agent, session_id) => inner.cancelTurn(agent, session_id);
    const port = origAgents(inner);
    if (!stepTabs) return port;
    return {
      ...port,
      runTurn: async (req) => {
        const mission_id = findRunning(req.session_id)?.mission_id;
        if (!mission_id) return port.runTurn(req);
        const end = await stepTabs.hold(mission_id); // D109d: the step meets the owner's attached tabs
        try {
          return await port.runTurn(req);
        } finally {
          await end();
        }
      },
    };
  };

  // The finding tool reports for the mission task whose turn started last and is not cancelled.
  const running = new Map<string, FindingContext>();
  const activeByTask = new Map<string, { agent: string; session_id: string; mission_id: string }>();
  let current: FindingContext | null = null;
  const hook: TaskHook = async (task, tctx: TaskContext) => {
    const res = await runner.hook(task, tctx);
    const mission_id = typeof task.mission_id === "string" ? task.mission_id : "";
    if (mission_id && !(res && "block" in res && res.block)) {
      const fc: FindingContext = { mission_id, task_id: task.task_id, agent_id: tctx.agent, session_id: tctx.session_id };
      running.set(tctx.session_id, fc);
      activeByTask.set(task.task_id, { agent: tctx.agent, session_id: tctx.session_id, mission_id });
      current = fc;
      tctx.signal.addEventListener("abort", () => {
        running.delete(tctx.session_id);
        activeByTask.delete(task.task_id);
        if (current === fc) current = [...running.values()].at(-1) ?? null;
      });
    }
    return res;
  };
  const unhook = onTask(hook);
  // The overlord says a mission ended (mission.mode push with `ended`): its panes on this machine close and its approval is forgotten;
  // a mode change forgets an approval given under the old mode.
  const unEnded = onMissionEnded((mission_id) => runner.endMission(mission_id));
  const unMode = onMissionMode((mission_id, mode) => runner.modeChanged(mission_id, mode));
  const handlers: Record<string, Handler> = {
    ...findingToolHandlers({ core: port, ...(ctx.pane ? { pane: ctx.pane } : {}), context: () => current }),
  };
  const cancelTask = async (taskId: string, reason?: string): Promise<void> => {
    runner.stopTask(taskId, reason); // R127: a step waiting on the owner, a watch or a page call ends too, not only the agent's turn
    const entry = activeByTask.get(taskId);
    if (entry && cancelLocalTurn) {
      const ses = runner.missionSession(entry.mission_id);
      await cancelLocalTurn(entry.agent, ses.segment > 1 ? ses.id : entry.session_id);
    }
  };
  // An agent acting on a pane (pane socket, panes.ts) is matched to its running step's mission here; the run's chat lines then name it
  const unPaneUse = setPaneUseMission((agent, paneId) => runner.notePaneUse(agent, paneId));
  return { runner, hook, handlers, cancelTask, stop: () => (unhook(), unEnded(), unMode(), unPaneUse()) };
}

/**
 * This node's leftovers finder, clean-up service and 10-minute sweeper over its real pane list (and, on the
 * overlord, the kanban cards). Dead references clear by themselves on start and every 10 minutes; a live app closes
 * only through the service, on the owner's yes.
 */
/** How long past its time limit a session may still be listed before it counts as stuck (its own timer ends it at the limit). */
const SESSION_GRACE_MS = 60_000;

export function bindCleanup(
  ctx: MissionsContext,
  extra: Pick<Parameters<typeof createNodeCleanup>[0], "missionRunning" | "missionName" | "cards" | "clearCardPane" | "remotes"> & {
    /** Overlord: the windows another machine has right now (undefined: the key names this machine; null: it did not answer, never judged). */
    liveOf?: (node: string) => Promise<Set<string> | null | undefined>;
  },
  onError: (err: unknown) => void,
): NodeCleanup {
  const ctl = ctx.localPanes as unknown as { list?: () => Array<Record<string, unknown>>; close(id: string, reason: string): Promise<void> } | null | undefined;
  const str = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);
  const panes = (): NodePane[] => {
    const out = new Map<string, NodePane>();
    for (const p of ctl?.list?.() ?? []) {
      const pane_id = str(p["pane_id"]);
      if (!pane_id) continue;
      const row: NodePane = { pane_id };
      for (const k of ["source", "opened_by", "mission_id", "mission_name", "app", "title"] as const) {
        const v = str(p[k]);
        if (v) row[k] = v;
      }
      out.set(pane_id, row);
    }
    for (const t of ctx.browserTabs?.() ?? []) if (!out.has(t.pane_id)) out.set(t.pane_id, { pane_id: t.pane_id, source: "browser_ext", app: t.app, title: t.title });
    return [...out.values()];
  };
  // Every clear is recorded with who and when in <state>/cleanup-log.jsonl (the ledger only takes the kinds in schema/v1/events.json).
  const logFile = ctx.stateDir ? path.join(ctx.stateDir, "cleanup-log.jsonl") : null;
  const record = (r: unknown): void => {
    if (!logFile) return;
    try {
      fs.mkdirSync(path.dirname(logFile), { recursive: true });
      fs.appendFileSync(logFile, `${JSON.stringify(r)}\n`);
    } catch (err) {
      onError(err);
    }
  };
  // The other kinds of leftovers. Each reader answers from the store the wire that owns it registered (cleanup_hook.ts) and
  // judges a window on the machine it belongs to; a store this node does not have lists nothing.
  const mission = (id: string): string => {
    const name = extra.missionName?.(id);
    return name ? `"${name}"` : id;
  };
  const judge = async <T extends { node_id: string; pane_id: string }>(rows: T[]): Promise<Array<T & { pane_live?: boolean | null }>> => {
    const lives = new Map<string, Promise<Set<string> | null | undefined>>();
    return Promise.all(
      rows.map(async (r) => {
        if (!extra.liveOf) return r;
        if (!lives.has(r.node_id)) lives.set(r.node_id, extra.liveOf(r.node_id).catch(() => null));
        const live = await lives.get(r.node_id)!;
        return live === undefined ? r : { ...r, pane_live: live === null ? null : live.has(r.pane_id) };
      }),
    );
  };
  const minionSlot = (): { slot_id: string; pane_id: string; label: string } | null => {
    const key = minionCanvas.get().main;
    const pane_id = key ? key.split("\0").pop() : "";
    return key && pane_id ? { slot_id: "minion-page/main", pane_id, label: "This machine's page canvas" } : null;
  };
  const { liveOf: _liveOf, ...nodeExtra } = extra;
  // above the longest explore chat wait (explore max 30 min + 5), so a running explore turn is never called stuck
  const turnLimit = ctx.chatTurnLimitMs ?? 40 * 60_000;
  const rest: Partial<Parameters<typeof createNodeCleanup>[0]> = {
    canvasSlots: async () => {
      const own = minionSlot();
      const rows = await judge((await cleanupStore("canvas")?.slots()) ?? []);
      return [
        ...(own ? [own] : []),
        ...rows.map((r) => ({ slot_id: r.id, pane_id: r.pane_id, ...(r.pane_live !== undefined ? { pane_live: r.pane_live } : {}), label: `The ${r.slot === "main" ? "main" : "second"} canvas of ${mission(r.mission_id)}` })),
      ];
    },
    clearCanvasSlot: async (id) => {
      if (id === "minion-page/main") return void minionCanvas.clear();
      await cleanupStore("canvas")?.clearSlot(id);
    },
    paneRows: async () => {
      const rows = await judge((await cleanupStore("canvas")?.rows()) ?? []);
      return rows.map((r) => ({ row_id: r.id, pane_id: r.pane_id, ...(r.pane_live !== undefined ? { pane_live: r.pane_live } : {}), label: `The window list of ${mission(r.mission_id)}${r.title ? ` (${r.title})` : ""}` }));
    },
    clearPaneRow: async (id) => {
      await cleanupStore("canvas")?.clearRow(id);
    },
    sessions: () =>
      (cleanupStore("sessions")?.sessions() ?? []).map((x) => ({ session_id: x.session_id, kind: x.kind, pane_id: x.pane_id, started_ms: x.ends_ms, limit_ms: SESSION_GRACE_MS })),
    clearSession: async (id) => {
      await cleanupStore("sessions")?.end(id);
    },
    approvals: async () => {
      const open = ctx.chatApprovals?.open?.() ?? [];
      const here = new Set(panes().map((p) => p.pane_id));
      return Promise.all(
        open.map(async (a) => {
          if (a.mission_id) return { request_id: a.request_id, ended: !extra.missionRunning(a.mission_id) }; // a run approval of a finished mission
          if (!a.pane_id) return { request_id: a.request_id, ended: false }; // waits on no window (terminal): never judged
          if (!a.node) return { request_id: a.request_id, ended: !here.has(a.pane_id) };
          const live = extra.liveOf ? await extra.liveOf(a.node).catch(() => null) : null;
          return { request_id: a.request_id, ended: live === undefined ? !here.has(a.pane_id) : live === null ? false : !live.has(a.pane_id) };
        }),
      );
    },
    clearApproval: (id) => void ctx.chatApprovals?.cancel(id),
    chats: () => {
      const now = Date.now();
      return (cleanupStore("chats")?.working() ?? []).map((c) => ({ chat_id: c.chat_id, working: true, running_turn: now - c.since_ms < turnLimit }));
    },
    clearChatWorking: (id) => void cleanupStore("chats")?.clear(id),
  };
  return createNodeCleanup({
    machine: os.hostname() || "this machine",
    panes,
    ...rest,
    ...(ctl ? { closePane: (id, reason) => ctl.close(id, reason) } : {}),
    record,
    ...nodeExtra,
    onError,
  });
}

function startMinion(ctx: MissionsContext, port: MissionsCorePort, role: string, config: MissionsConfig, auxToml: AuxToml, onError: (err: unknown) => void): MissionsHandle {
  // The runner's step lines also go to this machine's work recorder,
  // which the minion page's Agent Chat reads (GET /mission/api/assist workLines), as fleet.ts does for the TaskRunner's lines
  const local = localMissionRunner(ctx, port, config, onError, workNoteSender(ledgerFirstSender(port, onError)));
  const { runner, hook, handlers } = local;
  const unsteer = port.subscribe(["task.steer"], (d) => {
    runner.steer(d.envelope.payload as TaskSteer).catch(onError); // the core delivers a task.steer envelope's payload as sent
  });
  setLocalSteer((p) => runner.steer(p)); // the minion page's Talk to picker steers its own tasks through this
  // A minion cannot tell whether a mission ended, so the overlord says which missions are not finished with every clean-up
  // request (mission/src/cleanup/remote.ts). Until it has, no mission's app is called finished; the apps the owner opened and the
  // tabs he attached are listed and closed only when named. The overlord asks over terminal.run (command cleanup_op).
  let unfinished: Set<string> | null = null;
  const cleanup = bindCleanup(ctx, { missionRunning: (id) => (unfinished === null ? true : id ? unfinished.has(id) : unfinished.size > 0) }, onError);
  const cleanupMinion = createCleanupMinion({
    local: cleanup.local,
    panes: () => cleanup.livePaneIds(),
    setUnfinished: (ids) => { unfinished = ids ? new Set(ids) : null; },
    send: (kind, payload) => port.call("fleet.send", { kind, payload }),
    onError,
  });
  // wire_ui_minion.ts owns the terminal.run subscription and hands the clean-up questions over (cleanup_hook.ts).
  const unCleanupRun = setCleanupMinion({ handle: (payload) => cleanupMinion.handle(payload) });
  // bk1b: a minion backs itself up on the same schedule as the Overlord (its own core's backup.run, aux.toml [backup])
  const backup = startBackupSchedule({ call: (method, params) => port.call(method, params), config: auxToml.tail.backup, onError, ...(ctx.backupClock ? { clock: ctx.backupClock } : {}) });
  return {
    role,
    handlers,
    busHandlers: cleanupBusHandlers(cleanup.service),
    cleanup,
    runner,
    hook,
    poll: async () => {},
    degradedTick: async () => {},
    async close() {
      backup?.stop();
      cleanup.stop();
      unCleanupRun();
      setLocalSteer(null);
      local.stop();
      unsteer();
    },
  };
}

// ---- overlord ---------------------------------------------------------------------------------------------------

/**
 * The overlord's mission services, all fed by one ledger poll. Its parts: overlord_plan.ts (runs, plans, reruns, capability gaps),
 * overlord_judge.ts (blocks, stop, step results and reports, alerts, offline machines), overlord_chat.ts (the mission chat and what Agent
 * Chat asks about missions) and overlord_web.ts (the /mission/ web service, the attached tabs, the leftovers clean-up).
 */
function startOverlord(ctx: MissionsContext, port: MissionsCorePort, config: MissionsConfig, auxToml: AuxToml, onError: (err: unknown) => void): MissionsHandle {
  if (!config.mission.enabled) {
    return { role: "overlord", handlers: {}, poll: async () => {}, degradedTick: async () => {}, close: async () => {} };
  }
  // Poll at pollMs (1 s) while a mission runs or a rerun is asked, else every IDLE_POLL_MS. Our own mission writes wake the poll at once.
  const fastMs = ctx.pollMs ?? DEFAULT_POLL_MS;
  const idleMs = Math.max(fastMs, IDLE_POLL_MS);
  let hotUntil = 0;
  let primed = false; // the first read replays old events: those say nothing about what runs now
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollDelay = 0;
  let pollClosed = false;
  const schedulePoll = (ms: number) => {
    if (pollClosed) return;
    if (pollTimer) clearTimeout(pollTimer);
    pollDelay = ms;
    pollTimer = setTimeout(() => pollLoop(), ms);
    pollTimer.unref?.();
  };
  const noteHot = (kind: string) => {
    if (!primed || !HOT_KINDS.has(kind)) return;
    hotUntil = Date.now() + HOT_MS;
  };
  const append: MissionsCorePort["ledgerAppend"] = async (events) => {
    const r = await port.ledgerAppend(events);
    if (primed && events.some((e) => HOT_KINDS.has(e.kind))) {
      for (const e of events) noteHot(e.kind);
      if (pollTimer && pollDelay > fastMs) schedulePoll(fastMs);
    }
    return r;
  };
  // Steps assigned to the main machine run on the overlord's own TaskRunner (fleet.ts); with an app host (a pane
  // controller) they run through the same mission runner as a minion's: the app opens in a pane, the agent gets
  // the pane, approvals and findings of the mission.
  // Their progress ("Step n of m: ...", heartbeats, the paused question) goes where a minion's goes: through the sender of the
  // TaskRunner that runs them (fleet.ts selfSender -> this machine's task queue, ledger task_progress), so the task moves to running,
  // the lines show in the mission chat and the chat's Stop finds a running task. Before, a no-op sender dropped every line: the task
  // stayed claimed for the whole run and Stop to minion:<this machine> was refused.
  const stepTabs = createStepTabs(onError);
  let selfOut: { send(kind: string, payload: Record<string, unknown>): Promise<unknown> } | null = null;
  const selfProgress = {
    send: async (kind: string, payload: Record<string, unknown>): Promise<unknown> => {
      // A step of this machine's own minion (n-local) ended: its try goes to the planner journal (a remote one comes by the fleet bus)
      if (kind === "task.progress" && payload["step_try"]) plan.recordStepTry(payload);
      if (kind === "task.progress") judging.recordEndedSteps(payload);
      return selfOut ? selfOut.send(kind, payload) : { msg_id: "self" };
    },
  };
  const local = ctx.appHost ? localMissionRunner(ctx, port, config, onError, selfProgress, (mid, tid, sr) => judging.recordStepResults(mid, tid, sr), stepTabs) : null;
  if (local) {
    // fleet.ts startOverlord wraps the self TaskRunner's sender with runner.sender(selfSender): keep that inner sender for the progress
    const wrap = local.runner.sender.bind(local.runner);
    local.runner.sender = (inner) => {
      selfOut = inner;
      return wrap(inner);
    };
  }
  // The same mission.db and fleet.db files the fleet services keep (a second connection each).
  const missionStore = new MissionStore(dbPath(ctx.stateDir, "mission.db"));
  const missions = new Missions({ store: missionStore, append });
  const taskStore = new TaskStore(dbPath(ctx.stateDir, "fleet.db"));
  const tasks = new FleetTasks({ store: taskStore, append });
  const consumer = new FindingsConsumer(missionStore);
  const b: OverlordBase = { ctx, port, onError, append, missions, missionStore, tasks, taskStore, consumer };

  const scan = createMissionScan({ port, taskStore, missions, missionOf: (ev) => chat.missionOf(ev) });
  const projection = new KanbanProjection({ isOpen: scan.isOpen, load: async (m) => (await scan.scan(m)).kanban });
  // Card window ids Kheira's clean-up dropped stay dropped after a restart (the ledger replay would bring them back).
  const clearedFile = ctx.stateDir ? path.join(ctx.stateDir, "cleared-card-panes.json") : null;
  if (clearedFile) {
    try {
      const v = JSON.parse(fs.readFileSync(clearedFile, "utf8")) as unknown;
      if (Array.isArray(v)) projection.restoreClearedPanes(v.filter((x): x is string => typeof x === "string"));
    } catch { /* first run */ }
  }
  const kanban = createKanbanHandler({ projection });
  const chatTasks = chatTasksOf(taskStore, tasks);
  const plan = createOverlordPlan(b);
  const gaps = createOverlordGaps(b, { chatTasks, projection });
  const judging = createOverlordJudge(b, {
    plan,
    projection,
    local,
    rollout: gaps.rollout,
    scanKanban: async (m) => (await scan.scan(m)).kanban,
    chat: () => chat,
    missionEnded: (id) => unwireTrust.missionEnded(id),
  });
  const talk = createOverlordChat(b, { plan, judge: judging, scan, chatTasks, fleet: gaps.fleet, decideChange: (id, p) => gaps.changes.decide(id, p), local });
  const chat = talk.chat;
  const web = createOverlordWeb(b, { plan, judge: judging, chat: talk, projection, local });
  const clean = bindOverlordCleanup(b, { plan, projection, clearedFile });
  web.cleanup = clean.cleanup.service;
  // A card's review (mission cards, MC7 S4a): decided once per task and run from this node's own ledger, also on the catch-up
  // read after a restart; the book holds cards back from the dispatcher until that first read has filled it.
  const cardBook = ctx.cardBook ?? overlordCardBook;
  cardBook.expect();
  /** One plain line from the mission in its own chat with a fixed id (the card question's id makes a replay know it was asked). */
  const sayCardLine = async (mission_id: string, text: string, msg_id: string): Promise<void> => {
    const payload = { mission_id, msg_id, from: "mission", text, at: new Date().toISOString() };
    const [r] = await append([{ kind: "mission_msg" as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" }]);
    await chat.apply({ seq: r?.seq ?? 0, event_id: r?.event_id ?? msg_id, kind: "mission_msg", payload });
  };
  const cardLane = new CardLane({
    store: taskStore,
    record: (kind, payload) => tasks.record(kind, payload),
    book: cardBook,
    ask: (q) => sayCardLine(q.mission_id, q.text, q.msg_id),
    onError,
  });
  // The owner's Retry / Accept / Stop in the chat of a mission whose card waits on that question (its task is in review, no run
  // is open, so the steer way of a step's question does not reach it).
  const basePost = chat.post.bind(chat);
  chat.post = async (mission_id, body, by) => {
    const msg = await basePost(mission_id, body, by);
    const word = body?.to ? null : cardAnswerWord(body?.text);
    if (!word || !cardLane.waiting(mission_id)) return msg;
    try {
      const said = word === "stop" ? (await judging.stopIfOpen(mission_id, by))?.said : await cardLane.answer(mission_id, word, by);
      if (said) await sayCardLine(mission_id, said, `card-answer:${randomUUID().slice(0, 12)}`);
    } catch (err) {
      onError(err);
    }
    return msg;
  };
  // Operations pages (spec 010): machines and approvals, routed before the mission handlers.
  const ops = createOps({ fleetStatus: () => port.call("fleet.status", {}), kanban: projection, chat });

  const applyEvent = async (ev: MissionLedgerEvent) => {
    judging.noteBlock(ev);
    plan.apply(ev);
    const res = consumer.apply(ev);
    if (res.mission_id && res.changes?.length) {
      // The consumer moved the mission in the store from a task event; put each move on the ledger (idempotent).
      await missions.ledgerStateChanges(res.mission_id, res.changes, ev.event_id, `${ev.kind} moved the mission`).catch(onError);
    }
    projection.apply(ev);
    await judging.apply(ev);
    if (ev.imported !== 1) {
      gaps.apply(ev);
      cardLane.apply(ev); // a card's review: the report rides this node's own task_result (fleet.ts cardReportQueue)
    }
    if (!isDropEvent(ev)) await chat.apply(ev); // nc3: a machine that dropped out is told in one plain line (fleet.ts sayDropped)
    judging.settle(ev, res);
  };
  /** The traces wiring reads every event (the core's ledger.read always fills node_id and ts). */
  const feedTail = (ev: MissionLedgerEvent): void => unwireTail.feed(ev as LedgerEventLike);

  // Two cursors: the overlord's own ledger by seq, and the minions' replicated ledgers (pane_opened,
  // pane_action, mission_finding are only recorded there) by import_seq, since each minion has its own seq.
  let cursor = 0;
  let importCursor = 0;
  let lastMemTrim = 0;
  const pollOnce = async () => {
    if (!primed) scan.refreshOpen();
    for (;;) {
      const batch = await port.ledgerRead(cursor + 1, READ_BATCH);
      for (const ev of batch) {
        cursor = Math.max(cursor, ev.seq);
        noteHot(ev.kind);
        feedTail(ev);
        await applyEvent(ev);
      }
      if (!primed) (chat.trim(), projection.trim()); // M10: the replay never holds every ended mission at once
      if (batch.length < READ_BATCH) break;
    }
    cardBook.primed(); // the accepted results and return notes of the whole ledger are in the book now
    await cardLane.settle();
    await gaps.raise();
    await judging.postEndReports(cursor);
    if (port.ledgerReadImported) {
      for (;;) {
        const batch = await port.ledgerReadImported(importCursor + 1, READ_BATCH);
        for (const ev of batch) {
          importCursor = Math.max(importCursor, ev.import_seq ?? 0);
          noteHot(ev.kind);
          feedTail(ev);
          if (!skipImported(ev.kind)) await applyEvent(ev);
        }
        if (!primed) (chat.trim(), projection.trim());
        if (batch.length < READ_BATCH) break;
      }
    }
    await plan.handleRerunRequests();
    // After the first replay and then every ten minutes, only open missions and ended ones touched in the last day stay in memory
    if (!primed || Date.now() - lastMemTrim >= 10 * 60 * 1000) {
      lastMemTrim = Date.now();
      scan.refreshOpen();
      chat.trim();
      projection.trim();
      // what the replay filled for missions that left memory goes too (read after the whole replay and its candidates, never during)
      const held = new Set([...chat.held(), ...projection.heldMissions()]);
      gaps.trim(held);
      judging.trim(held);
      plan.trim();
    }
    primed = true;
  };
  // The sweep on start runs before the first read of the ledger, when no card is known yet; run it once more right after.
  let cleanedAfterFirstRead = false;
  const sweepLeftoversOnce = async () => {
    if (cleanedAfterFirstRead) return;
    cleanedAfterFirstRead = true;
    await clean.cleanup.local.sweep().catch(onError);
  };
  let polling: Promise<void> | null = null;
  const poll = (): Promise<void> => {
    polling ??= pollOnce()
      .then(judging.sweepStuckJudging)
      .then(sweepLeftoversOnce)
      .catch(onError)
      .finally(() => {
        polling = null;
      });
    return polling;
  };

  // Spec 011 wiring point.
  stepTabs.guard(web);
  const unwireTrust = wireTrustOverlord({ port, append, router: web, missions, tasks, chat, config: auxToml.trust, onError,
    ...(ctx.configDir ? { skillsDirs: [path.join(ctx.configDir, "skills")] } : {}),
    memory: gaps.changes.memory,
    ...(ctx.runTurn ? { runTurn: (prompt: string) => ctx.runTurn!({ mission_id: "trust", prompt, attempt: 1 }).then((r) => r.text) } : {}),
  });
  plan.setModes(unwireTrust.modes);
  void unwireTrust.sweepEnded().catch(onError); // D48: panes left by missions that ended before this start close too
  const unwireTail = wireTailOverlord({ port, append, router: web, ledger: port, fleetStatus: () => port.call("fleet.status", {}),
    config: auxToml.tail, onError, ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}), ...(ctx.backupClock ? { backupClock: ctx.backupClock } : {}) }); // spec 013 T182
  const unwireUi = wireUiOverlord({ ...(ctx.abilitiesTimeoutMs ? { skillsTimeoutMs: ctx.abilitiesTimeoutMs } : {}), port, append, ...(ctx.core?.endpoint ? { coreEndpoint: ctx.core.endpoint } : {}), router: web, ledger: port, fleetStatus: () => port.call("fleet.status", {}),
    ...(ctx.runTurn ? { runTurn: ctx.runTurn } : {}), ...(ctx.assistControl ? { control: ctx.assistControl } : {}), config: auxToml.tail, onError,
    ...(ctx.configDir ? { configDir: ctx.configDir } : {}), ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}),
    ...(ctx.localPanes ? { localPanes: ctx.localPanes } : {}), ...(ctx.localDesktop ? { localDesktop: ctx.localDesktop } : {}), ...(ctx.browserTabs ? { browserTabs: ctx.browserTabs } : {}), ...(ctx.chatApprovals ? { approvals: ctx.chatApprovals } : {}), ...(ctx.ownerTurns ? { ownerTurns: ctx.ownerTurns } : {}),
    missionFeed: (id) => (void chat.ensure(id).catch(onError), chat.list(id)) }); // spec 015 T211; R165: the mission's lines in Agent Chat
  plan.setAskSkills(unwireUi.askSkills);
  const unwireNotify = wireNotify({ port, config: auxToml.notify, onError });
  const unwireVoice = wireVoiceOverlord({ onError }); // R77: /mission/api/voice/{status,assets}; the socket upgrades in panes.ts

  function pollLoop(): void {
    pollTimer = null;
    void (async () => {
      try {
        await poll();
        if (judging.missionRuns()) await judging.degradedTick();
      } catch (err) {
        onError(err);
      }
      schedulePoll(judging.missionRuns() || Date.now() < hotUntil ? fastMs : idleMs);
    })();
  }
  schedulePoll(fastMs);

  return {
    role: "overlord",
    handlers: local ? local.handlers : {},
    ...(local ? { runner: local.runner, hook: local.hook } : {}),
    consumer,
    kanban,
    chat,
    judge: judging.judge,
    web,
    busHandlers: cleanupBusHandlers(clean.cleanup.service),
    cleanup: clean.cleanup,
    async http(req, res) {
      if (await handlePlannerHttp(plan.plannerJournal, req, res)) return true; // R158: the planner's lessons, seen and edited by the owner
      if (await nodeMemoryHttp().handle(req, res)) return true; // v1.1.0 C9: the Memory page's GET rows (read-only; owner edits go through chat)
      if (await nodeDesktopAppsHttp().handle(req, res)) return true; // v1.4.0 cu8e: this machine's Always apps, with Ask again (no route adds one)
      if (await ops.http(req, res)) return true;
      if (await unwireTail.http(req, res)) return true;
      if (await unwireVoice.http(req, res)) return true;
      if (await unwireUi.http(req, res)) return true;
      const km = /^\/mission\/api\/([^/?]+)\/kanban(?:\?|$)/.exec(req.url ?? "");
      if (km) await projection.ensure(decodeURIComponent(km[1]!)).catch(onError); // M10: a mission that left memory is read from the ledger first
      if (kanban.handle(req, res)) return true;
      if (await handleChatHttp(chat, req, res)) return true;
      return handleJudgeHttp(judging.judge, req, res);
    },
    poll,
    held: () => ({ chat: chat.held(), kanban: projection.heldMissions() }),
    degradedTick: judging.degradedTick,
    async close() {
      clean.close();
      local?.stop();
      pollClosed = true;
      if (pollTimer) clearTimeout(pollTimer);
      judging.close();
      await polling;
      await gaps.changes();
      await unwireTrust();
      await unwireTail();
      await unwireUi();
      await unwireNotify();
      await unwireVoice();
      kanban.close();
      cardBook.primed(); // never hold the dispatcher's cards for a lane that is gone
      missionStore.db.close();
      taskStore.db.close();
    },
  };
}

/**
 * Mounts every /mission/ route on the overlord canvas server (the one the front door proxies to over the aux
 * socket): first the missions http() chain (ops, kanban, chat, judge), then the mission web router (pages,
 * /mission/api/missions, plan, start, changes) over the real service; everything else falls to the canvas routes.
 */
export function mountMissionHttp(
  canvas: { mountMission(h: MissionRequestHandler | null): void } | null | undefined,
  missions: MissionsHandle | void,
  /** The browser extension routes (/mission/api/browser/*); they answer first and need no mission service. */
  ext?: { handle(req: Parameters<MissionRequestHandler>[0], res: Parameters<MissionRequestHandler>[1]): Promise<boolean> } | null,
): void {
  if (!canvas) return;
  if (!missions || !missions.http || !missions.web) {
    if (ext) canvas.mountMission((req, res) => ext.handle(req, res));
    return;
  }
  const router = createMissionHandler({ service: missions.web });
  const chain = missions.http.bind(missions);
  canvas.mountMission(async (req, res) => (ext && (await ext.handle(req, res))) || (await chain(req, res)) || router.handle(req, res));
}

// ---- real core adapter ------------------------------------------------------------------------------------------

/** socketFleetCore plus ledger.read on the core client. */
export function socketMissionsCore(core: CoreClient, onError?: (err: unknown) => void): MissionsCorePort {
  const base = socketFleetCore(core, onError);
  return {
    ...base,
    ledgerRead: async (from_seq, limit, kinds) => (await core.ledgerRead({ from_seq, limit, ...(kinds ? { filter: { kinds } } : {}) })).events as MissionLedgerEvent[],
    ledgerReadImported: async (from_seq, limit, kinds) =>
      (await core.ledgerRead({ from_seq, limit, filter: { imported: true, ...(kinds ? { kinds } : {}) } })).events as MissionLedgerEvent[],
  };
}
