// Sprint-10 mission services of the aux node (card T115; specs/009-missions/tasks.md O9d hook startMissions, O10a).
// Specification references:
// - specs/009-missions/spec.md design decisions 1 (state machine on the overlord, driven by ledger events), 2 (the app
//   of a task is an origin in the task, never a fixed app), 3 (mission_finding, task.steer as the E28 steer), 5 and 7
//   (kanban/chat are read-side projections served under /mission/api/*), 10 (failures end visible)
// - specs/009-missions/tasks.md sprint 10 wave 0 (API shapes) and waves 1-2 (T107-T114)
//
// On a minion: the T107 mission runner registered on the process-wide T100 onTask hook, the O2M `task.steer`
// subscription applied by the runner, and the T108 `mission.finding` tool (handlers["mission.finding"]) bound to the
// running mission task. On the overlord ([mission] enabled): the T108 findings consumer, the T109 kanban projection,
// the T110 chat, the T112 goal judge and the T114 degraded pass, all fed by one ledger.read cursor; handle.http()
// answers /mission/api/<id>/kanban, /mission/api/kanban, /mission/api/stream, chat and confirm/override.
// [mission] apps (aux.toml) lists the origins a mission task may open on this node by default; empty by default.

import { atomicWriteJsonSync } from "@trellis/aux-sdk";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";

import type { CoreClient, LedgerAppendEventInput } from "@trellis/aux-sdk";
import { BLOCK_CANCELLED, onTask, type TaskContext, type TaskHook } from "../../fleet/src/minion/index.ts";
import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { MissionStore, Missions } from "../../mission/src/index.ts";
import { parseStaleAfterS } from "../../mission/src/runner/fresh.ts";
import { createMissionRunner, type AppHost, type MissionAgentPort, type MissionRunner, type StepResult } from "../../mission/src/runner/index.ts";
import { nodeContextMeter } from "../../mission/src/web/context_meter.ts";
import { FindingsConsumer, findingToolHandlers, type FindingContext, type FindingPane } from "../../mission/src/findings/index.ts";
import { isDesktopPaneId } from "../../mission/src/openapp/minion.ts";
import { KanbanProjection } from "../../mission/src/kanban/project.ts";
import { buildMissionReport, type MissionReport } from "../../mission/src/kanban/report.ts";
import { createKanbanHandler, type KanbanHandler } from "../../mission/src/kanban/api.ts";
import { Alerts, memoryNotifications, type NotificationsPort } from "../../mission/src/chat/alerts.ts";
import { MissionChat, handleChatHttp, type ChatTask } from "../../mission/src/chat/api.ts";
import { missionWordOf, wordStep } from "../../mission/src/assist/mission_words.ts";
import { workedNotWaitingLine } from "../../mission/src/runner/steps.ts";
import { ownerChangesOf, ownerChatNotes } from "../../mission/src/plan/owner_change.ts";
import { setLocalSteer } from "../../mission/src/chat/minion_agents.ts";
import { GoalJudge, JUDGE_EVENT_KINDS, handleJudgeHttp, judgeMission } from "../../mission/src/judge/index.ts";
import type { RunTurnFn } from "../../mission/src/plan/index.ts";
import { REASON_OFFLINE, degraded } from "../../mission/src/degraded.ts";
import { createOps } from "../../mission/src/ops/index.ts";
import { cleanupStore, setCleanupMinion, setCleanupOut } from "./cleanup_hook.ts";
import { minionCanvas } from "../../mission/src/canvasstate/minion.ts";
import { emitPaneUse, paneUseOfProgress, setPaneUseMission } from "./pane_canvas.ts";
import { writeLogLine } from "./node.ts";
import { cleanupBusHandlers, createCleanupMinion, createCleanupRemote, createNodeCleanup, type NodeCleanup, type NodePane } from "../../mission/src/cleanup/index.ts";
import { loadNotifyConfig, loadTailConfig, loadTrustConfig, parseTomlSubset } from "./config.ts";
import { wireChangesOverlord } from "./wire_changes_overlord.ts";
import { endedMissionOf, wireTrustOverlord } from "./wire_trust_overlord.ts";
import { onMissionEnded, onMissionMode } from "./wire_trust_minion.ts";
import type { Modes } from "../../mission/src/trust/modes.ts";
import { wireTailOverlord } from "./wire_tail_overlord.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";
import { planningFleetStatus } from "./plan_self.ts";
import { wireNotify } from "./wire_notify.ts";
import { wireVoiceOverlord } from "./wire_voice.ts";
import { collectAppAbilities, onlineMinions, type AppRecord, type MinionInfo, planEdit, missionStart, planMission, takeWork as takeWorkTask, runStillRunningText, missionPlainName, type AskSkills } from "../../mission/src/plan/index.ts";
import { nodeLearnSkillCard, nodeStepPort } from "./wire_learn.ts";
import type { StepPort } from "../../mission/src/runner/index.ts";
import type { WorkRequest } from "../../mission/src/assist/index.ts";
import { postMissionChatLine } from "../../mission/src/assist/index.ts";
import { isOpenMission, readAssistChatsSync } from "../../mission/src/assist/assist.ts";
import type { MissionLineNames } from "../../mission/src/assist/mission_lines.ts";
import { APPROVAL_REFUSAL, blockOf, continueBlocked, continueText, QUESTION_REFUSAL, stopReason, type BlockedTask, type MissionBlock } from "../../mission/src/plan/resume.ts";
import { byTime, isOwnerQuestion } from "../../mission/src/findings/consume.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createMissionHandler } from "../../mission/src/web/routes.ts";
import { MissionWebError, type MissionWebService } from "../../mission/src/web/types.ts";
import type { MissionRequestHandler } from "../../canvas/src/server/index.ts";
import { createGapHandler, type TaskBlockedGap } from "../../mission/src/gap/index.ts";
import { createRollout } from "../../mission/src/changes/rollout.ts";
import { ledgerFirstSender, socketFleetCore, workNoteSender, type FleetCorePort } from "./fleet.ts";
import { PlanJournalStore, stepTriesFromResults, stepTryFrom } from "../../mission/src/learn/plan_journal.ts";
import { handlePlannerHttp } from "../../mission/src/learn/plan_journal_http.ts";
import { nodeMemoryHttp } from "../../mission/src/memory/memory_http.ts";
import { isCleanupStep } from "../../mission/src/plan/cleanup.ts";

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

/** v1.2.0 M10 (R206): the first day of a mission's quiet time that its lines, board and report stay in memory after it ends. */
const MISSION_KINDS = ["mission_msg", "steer", "follow_up", "task_assigned", "task_claimed", "task_progress", "task_result", "task_blocked", "mission_finding", "approval_requested", "approval_decided", "approval_expired", "mission_goal_judgement", "change_proposed", "change_decided", "pane_opened", "pane_action", "mission_state_change"] as const;

/** `report:<mission>` (run 1) or `report:<mission>:<run>` -> the mission id (M10: the sets of already posted reports are trimmed by mission). */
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
  stateDir?: string;
  onError?: (err: unknown) => void;
  /** R203-D: structured log sink (defaults to writeLogLine on stderr). */
  log?: (entry: { level: "debug" | "info" | "warn" | "error"; msg: string; [k: string]: unknown }) => void;
  /** Overrides the socket adapter around `core` (tests). */
  missionsCore?: MissionsCorePort;
  /** Minion: opens a task's app (A10 web pane / E16-S08 desktop). Default refuses, so the task blocks app_crash. */
  appHost?: AppHost;
  /** R136: a mission step starts its turn on this node: the owner's attached tabs join its mission now (wire_services.ts bindBrowserTabMission). */
  onStepStart?: (mission: { id: string; name: string }) => Promise<void> | void;
  /** Overlord: its own A10 pane controller, so the owner's Open app on the main machine opens a pane here (card t_b0b0a212). */
  localPanes?: import("../../mission/src/openapp/minion.ts").OpenAppPanes | null;
  /** R111: how long the overlord waits for a minion's clean-up answer (default 15 s; tests shorten it). */
  cleanupTimeoutMs?: number;
  /** R111b: how long a chat may be marked working before it counts as stuck (default 30 minutes; tests shorten it). */
  chatTurnLimitMs?: number;
  /** Overlord: its own Windows desktop (a getter), so the owner's Open app can start a desktop app on the main machine (R81). */
  localDesktop?: () => import("../../mission/src/openapp/minion.ts").OpenAppDesktop | null | undefined;
  /** The tabs the owner attached from his own Chrome on this node (browser extension); Agent Chat lists them (card t_67ea0d28). */
  browserTabs?: () => Array<{ pane_id: string; app: string; url: string; title: string }>;
  /** Overlord: the approvals Agent Chat shows (own panes announce here; minion panes forward their notices). */
  chatApprovals?: import("../../mission/src/assist/index.ts").ChatApprovals;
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
  /** R123: Agent Chat's /stop, /steer and /btw on the live assist agent (mission/src/assist/control.ts assistControlFromTurns). */
  assistControl?: import("../../mission/src/assist/assist.ts").AssistControl;
  /** Overlord ledger poll and degraded tick (default 1 s). */
  pollMs?: number;
}

/**
 * R112d (the R112b review fix): how the overlord asks a machine for its learned skills of an app, for the planner's app card. The main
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
  /** R111: agent bus handlers `cleanup.list` / `cleanup.clean` (the agent tool `cleanup`); the node merges them into its bus handlers. */
  busHandlers?: Record<string, (agent: string, params: unknown) => Promise<unknown>>;
  /** R111: this node's leftovers finder, service and sweeper. */
  cleanup?: NodeCleanup;
  /** Overlord: the real service behind the /mission/ web router (list, create, plan, plan edit, start). */
  web?: MissionWebService;
  /** Overlord: reads new ledger events into every projection. */
  poll(): Promise<void>;
  /** Overlord (M10): the missions whose chat lines and board are in memory right now. */
  held?(): { chat: string[]; kanban: string[] };
  /** Overlord: one offline-minion pass (degraded tasks, blocked missions). */
  degradedTick(): Promise<void>;
  close(): Promise<void>;
}

export const DEFAULT_POLL_MS = 1_000;
/** v1.2.0 M5a: the overlord's poll while no mission runs (and no rerun was asked). */
export const IDLE_POLL_MS = 5_000;
/** How long the poll stays at the fast rate after a mission or rerun event (a mission's first task claim may come a moment later). */
const HOT_MS = 30_000;
const HOT_KINDS = new Set(["mission_created", "mission_state_change", "mission_rerun_requested"]);
const READ_BATCH = 500;

/** `http(s)://host[:port]` of a URL, or null. */
function originOf(u: string): string | null {
  try {
    const url = new URL(u);
    return url.protocol === "http:" || url.protocol === "https:" ? url.origin : null;
  } catch {
    return null;
  }
}

/** Whether a mission may open `url`: any http(s) website (owner 2026-11-24: no approved-site list). `apps` is
 * kept as the mission's default app suggestions only. */
export function originAllowed(_apps: readonly string[], url: string): boolean {
  return originOf(url) !== null;
}

/** `[mission] enabled` (default true on the overlord) and `[mission] apps` (origins; default empty) from aux.toml. */
export function loadMissionsConfig(configDir: string | undefined, role: string): MissionsConfig {
  const cfg: MissionsConfig = { mission: { enabled: role === "overlord", apps: [] } };
  if (!configDir) return cfg;
  let text: string;
  try {
    text = fs.readFileSync(path.join(configDir, "aux.toml"), "utf8");
  } catch {
    return cfg;
  }
  const mission = parseTomlSubset(text).mission as Record<string, unknown> | undefined;
  if (mission && typeof mission.enabled === "boolean") cfg.mission.enabled = mission.enabled;
  if (mission && Array.isArray(mission.apps)) {
    cfg.mission.apps = mission.apps.flatMap((a) => (typeof a === "string" ? (originOf(a) ?? []) : []));
  }
  return cfg;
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
  const config = loadMissionsConfig(ctx.configDir, role);
  return role === "overlord" ? startOverlord(ctx, port, config, onError) : startMinion(ctx, port, role, config, onError);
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
 * R112e: the step port with a `snap` added when this node can take a frame of a pane (watchPaneOf): a watch step keeps a small picture at its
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
 * R112e rework: the pane source of a REAL node, for MissionsContext.pane (wire_services.ts sets it). Its frame comes from the node's pane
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

// ---- the owner's attached tabs and the main machine's own steps ------------------------------------------------

/** The node's selected mission, which attached browser tabs join (wire_services.ts bindBrowserTabMission sets it on `web`). */
interface TabSelection {
  get(): { id: string; name: string } | null;
  select(missionId: string | null): Promise<void>;
}

/**
 * D109d: a mission's agent meets only its own mission's attached tabs. On a minion the tabs join the mission that runs there; on the main
 * machine they followed the mission picked on the Operation page, so a step of any other mission saw an empty pane_list. While a step runs
 * here the tabs join its mission (the latest step wins, as on a minion); the owner's pick is remembered and applies when the steps end.
 * A pane the owner took over stays refused: that is its lease, not this selection.
 */
function createStepTabs(onError: (err: unknown) => void) {
  let real: TabSelection | undefined;
  let pick: string | null | undefined; // the owner's last pick on the page; undefined: the page has not said
  const steps: Array<{ mission_id: string }> = [];
  const select = async (id: string | null): Promise<void> => {
    try {
      await real?.select(id);
    } catch (err) {
      onError(err);
    }
  };
  const selection: TabSelection = {
    get: () => real?.get() ?? null,
    async select(id) {
      pick = id;
      if (steps.length === 0) await real?.select(id);
    },
  };
  return {
    /** Puts `selection` on the web service: what is assigned there later is the node's real selection, reached through the step hold. */
    guard(web: object): void {
      Object.defineProperty(web, "selection", { configurable: true, enumerable: true, get: () => (real ? selection : undefined), set: (v: TabSelection) => void (real = v) });
    },
    /** A step of `mission_id` starts here. Returns the end of that step. */
    async hold(mission_id: string): Promise<() => Promise<void>> {
      const step = { mission_id };
      steps.push(step);
      await select(mission_id);
      return async () => {
        steps.splice(steps.indexOf(step), 1);
        const next = steps.length > 0 ? steps[steps.length - 1]!.mission_id : pick;
        if (next !== undefined) await select(next);
      };
    },
  };
}

// ---- minion -----------------------------------------------------------------------------------------------------

/**
 * The T107 mission runner of this node with its onTask hook and the finding tool context. A minion runs its mission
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
): { runner: MissionRunner; hook: TaskHook; handlers: Record<string, Handler>; cancelTask: (taskId: string, reason?: string) => Promise<void>; stop: () => void } {
  const runner = createMissionRunner({
    // v1.1.1 D19 (R195): a step the check did not confirm keeps its recording until the owner answers ("step 4 worked" keeps it as a skill)
    holdLearnForOwner: true,
    host: ctx.appHost ?? noHost,
    agent: ctx.missionAgent ?? noAgent,
    allowOrigin: (origin) => originAllowed(config.mission.apps, origin),
    storeBlob: async (text) => {
      const r = await port.call<{ sha256?: string }>("blob.put", {
        content_type: "application/json",
        encoding: "base64",
        data: Buffer.from(text, "utf8").toString("base64"),
      });
      if (!r?.sha256) throw new Error("blob.put returned no hash");
      return r.sha256.startsWith("sha256:") ? r.sha256 : `sha256:${r.sha256}`;
    },
    // Steer answers and step progress of mission tasks are task.* too: ledger first, as the TaskRunner's (fleet.ts).
    sender: sender as never,
    onError,
    // R166: a watch's data older than this many seconds is not live (KHEIRA_STALE_AFTER_S; default 300)
    ...(parseStaleAfterS(process.env["KHEIRA_STALE_AFTER_S"]) !== undefined ? { staleAfterS: parseStaleAfterS(process.env["KHEIRA_STALE_AFTER_S"])! } : {}),
    ...(ctx.onStepStart ? { onStepStart: ctx.onStepStart } : {}),
    // R180: a step starting on its pane puts that pane on the mission's canvas (main machine) and on this machine's minion page canvas
    onPaneUse: (e) => emitPaneUse(e),
    // R183: the pause between plan steps (KHEIRA_STEP_PAUSE_MS; default 3000, 0 = none)
    ...(/^\d+$/.test(process.env["KHEIRA_STEP_PAUSE_MS"] ?? "") ? { stepPauseMs: Number(process.env["KHEIRA_STEP_PAUSE_MS"]) } : {}),
    // R205-E: context usage and compaction count from the node's meter for rollover at brief() time
    contextUsage: (session_id) => nodeContextMeter().sessionUsage(session_id),
    compactions: (session_id) => nodeContextMeter().compactions(session_id),
    // R112d: a plan's once steps run one by one (skill, direct way, agent on the page) with their done-when checked from page structure
    // D109e: the port reads this node's ledger, so a stuck step's extra try gets the mission's recommendation lines
    // R112e: ...and a timed watch step keeps a small picture (a stored frame of the pane) at its start, on each target change and at its end
    steps: withWatchPictures(ctx.missionSteps ?? nodeStepPort(port), watchPaneOf(ctx), async (jpeg) => {
      const r = await port.call<{ sha256?: string }>("blob.put", { content_type: "image/jpeg", encoding: "base64", data: Buffer.from(jpeg).toString("base64") });
      if (!r?.sha256) throw new Error("blob.put returned no hash");
      return r.sha256.startsWith("sha256:") ? r.sha256 : `sha256:${r.sha256}`;
    }),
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
  // D48: the overlord says a mission ended (mission.mode push with `ended`): its panes on this machine close and its approval is forgotten;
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
  // R180: an agent acting on a pane (pane socket, panes.ts) is matched to its running step's mission here; the run's chat lines then name it
  const unPaneUse = setPaneUseMission((agent, paneId) => runner.notePaneUse(agent, paneId));
  return { runner, hook, handlers, cancelTask, stop: () => (unhook(), unEnded(), unMode(), unPaneUse()) };
}

/**
 * R111: this node's leftovers finder, clean-up service and 10-minute sweeper over its real pane list (and, on the
 * overlord, the kanban cards). Dead references clear by themselves on start and every 10 minutes; a live app closes
 * only through the service, on the owner's yes.
 */
/** How long past its time limit a session may still be listed before it counts as stuck (its own timer ends it at the limit). */
const SESSION_GRACE_MS = 60_000;

function bindCleanup(
  ctx: MissionsContext,
  extra: Pick<Parameters<typeof createNodeCleanup>[0], "missionRunning" | "missionName" | "cards" | "clearCardPane"> & {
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
  // R111b: the other kinds of leftovers. Each reader answers from the store the wire that owns it registered (cleanup_hook.ts) and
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

function startMinion(ctx: MissionsContext, port: MissionsCorePort, role: string, config: MissionsConfig, onError: (err: unknown) => void): MissionsHandle {
  // D12 (10 Dec "effibit01's own page also showed no step lines"): the runner's step lines also go to this machine's work recorder,
  // which the minion page's Agent Chat reads (GET /mission/api/assist workLines), as fleet.ts does for the TaskRunner's lines
  const local = localMissionRunner(ctx, port, config, onError, workNoteSender(ledgerFirstSender(port, onError)));
  const { runner, hook, handlers } = local;
  const unsteer = port.subscribe(["task.steer"], (d) => {
    runner.steer(d.envelope.payload as never).catch(onError);
  });
  setLocalSteer((p) => runner.steer(p as never)); // the minion page's Talk to picker steers its own tasks through this
  // R111: a minion cannot tell whether a mission ended, so the overlord says which missions are not finished with every clean-up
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
      cleanup.stop();
      unCleanupRun();
      setLocalSteer(null);
      local.stop();
      unsteer();
    },
  };
}

// ---- overlord ---------------------------------------------------------------------------------------------------

function chatTask(
  t: { task_id: string; mission_id: string | null; assignee: string; state: string; title: string; app: Record<string, unknown> | null },
  claimedBy?: string | null,
): ChatTask {
  return {
    task_id: t.task_id,
    mission_id: t.mission_id,
    assignee: t.assignee,
    // the machine that really runs it: the node that claimed it (a capability:<c> task), else the planned minion
    ...(claimedBy ? { minion: `minion:${claimedBy}` } : t.assignee.startsWith("minion:") ? { minion: t.assignee } : {}),
    state: t.state,
    instruction: t.title,
    app: t.app,
  };
}

function startOverlord(ctx: MissionsContext, port: MissionsCorePort, config: MissionsConfig, onError: (err: unknown) => void): MissionsHandle {
  if (!config.mission.enabled) {
    return { role: "overlord", handlers: {}, poll: async () => {}, degradedTick: async () => {}, close: async () => {} };
  }
  // v1.2.0 M5a: poll at pollMs (1 s) while a mission runs or a rerun is asked, else every IDLE_POLL_MS. Our own mission writes wake the poll at once.
  const fastMs = ctx.pollMs ?? DEFAULT_POLL_MS;
  const idleMs = Math.max(fastMs, IDLE_POLL_MS);
  let hotUntil = 0;
  let primed = false; // the first read replays old events: those say nothing about what runs now
  let pollTimer: ReturnType<typeof setTimeout> | null = null;
  let pollDelay = 0;
  let pollClosed = false;
  let pollLoop: () => void = () => {};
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
  const append = async (events: LedgerAppendEventInput[]) => {
    const r = await port.ledgerAppend(events);
    if (primed && events.some((e) => HOT_KINDS.has(e.kind))) {
      for (const e of events) noteHot(e.kind);
      if (pollTimer && pollDelay > fastMs) schedulePoll(fastMs);
    }
    return r;
  };
  // Steps assigned to the main machine run on the overlord's own TaskRunner (fleet.ts); with an app host (a pane
  // controller) they run through the same T107 mission runner as a minion's: the app opens in a pane, the agent gets
  // the pane, approvals and findings of the mission.
  // R145: their progress ("Step n of m: ...", heartbeats, the paused question) goes where a minion's goes: through the sender of the
  // TaskRunner that runs them (fleet.ts selfSender -> this machine's task queue, ledger task_progress), so the task moves to running,
  // the lines show in the mission chat and the chat's Stop finds a running task. Before, a no-op sender dropped every line: the task
  // stayed claimed for the whole run and Stop to minion:<this machine> was refused.
  let onLocalStepResults: ((missionId: string, taskId: string, stepResults: StepResult[]) => void) | null = null;
  const stepTabs = createStepTabs(onError);
  let selfOut: { send(kind: string, payload: Record<string, unknown>): Promise<unknown> } | null = null;
  const selfProgress = {
    send: async (kind: string, payload: Record<string, unknown>): Promise<unknown> => {
      // R158: a step of this machine's own minion (n-local) ended: its try goes to the planner journal (a remote one comes by the fleet bus)
      if (kind === "task.progress" && payload["step_try"]) recordStepTry(payload);
      return selfOut ? selfOut.send(kind, payload) : { msg_id: "self" };
    },
  };
  const local = ctx.appHost
    ? localMissionRunner(ctx, port, config, onError, selfProgress, (mid, tid, sr) => onLocalStepResults?.(mid, tid, sr), stepTabs)
    : null;
  if (local) {
    // fleet.ts startOverlord wraps the self TaskRunner's sender with runner.sender(selfSender): keep that inner sender for the progress
    const wrap = local.runner.sender.bind(local.runner);
    local.runner.sender = (inner) => {
      selfOut = inner;
      return wrap(inner);
    };
  }
  // The same mission.db and fleet.db files the T106 fleet services keep (a second connection each).
  const missionStore = new MissionStore(dbPath(ctx.stateDir, "mission.db"));
  const missions = new Missions({ store: missionStore, append });
  const taskStore = new TaskStore(dbPath(ctx.stateDir, "fleet.db"));
  const tasks = new FleetTasks({ store: taskStore, append });

  // R158: the planner learns from every mission step (learn/plan_journal.ts): one planner skill per app on this machine, the one that
  // plans, kept outside the skills folder (deleting all learned skills never touches it). Steps of this machine's own minion come through
  // selfProgress, a remote minion's (effibit01) through the fleet bus below; a machine that sends no step_try is read from its step results.
  const plannerJournal = ctx.stateDir ? new PlanJournalStore(path.join(ctx.stateDir, "planner")) : null;
  const stepTryHeard = new Set<string>(); // `<task>/<step>` a step_try brought: that task's step results then add nothing for it
  const appOfTask = (task_id: string): { app?: string; app_name?: string; mission_id?: string } => {
    const t = task_id ? taskStore.get(task_id) : null;
    const a = t?.app ?? null;
    const app = typeof a?.["origin"] === "string" ? a["origin"] : typeof a?.["app_id"] === "string" ? a["app_id"] : undefined;
    return { ...(app ? { app } : {}), ...(typeof a?.["name"] === "string" ? { app_name: a["name"] } : {}), ...(t?.mission_id ? { mission_id: t.mission_id } : {}) };
  };
  const recordStepTry = (payload: Record<string, unknown>): void => {
    if (!plannerJournal) return;
    try {
      const t = stepTryFrom(payload, { ...appOfTask(typeof payload["task_id"] === "string" ? payload["task_id"] : ""), nowIso: new Date().toISOString() });
      if (!t) return;
      stepTryHeard.add(`${t.task_id}/${t.step}`);
      plannerJournal.record(t);
    } catch (err) {
      onError(err);
    }
  };
  const journalStepResults = (missionId: string, taskId: string, stepResults: StepResult[]): void => {
    if (!plannerJournal) return;
    try {
      const known = appOfTask(taskId);
      if (!known.app) return;
      const rows = missions.get({ mission_id: missionId }).tasks;
      const p = { mission_id: missionId, task_id: taskId, app: known.app, ...(known.app_name ? { app_name: known.app_name } : {}), nowIso: new Date().toISOString(), heard: stepTryHeard };
      for (const t of stepTriesFromResults(p, rows, stepResults, isCleanupStep)) plannerJournal.record(t);
    } catch (err) {
      onError(err);
    }
  };

  const consumer = new FindingsConsumer(missionStore);
  // R87: what each task_blocked event said (the plain line, the step), for the mission view's `block`; refilled from the ledger on a restart.
  const blockInfo = new Map<string, { reason: string; detail?: string; step?: number; steps?: number; node?: string }>();
  // R87: a Continue starts a new task that takes over from the blocked one (body.resume_of); the old one no longer holds the mission blocked.
  const markTakenOver = (task_id: string): void => {
    missionStore.stmt("UPDATE mission_task_states SET final = 1 WHERE task_id = ? AND state = 'blocked'").run(task_id);
  };
  // v1.2.0 M10 (R206): the open missions (store state, refreshed before each trim); only they and ended ones touched in the last day stay in memory.
  let openIds = new Set<string>();
  const refreshOpen = (): void => {
    const now = Date.now();
    openIds = new Set(
      missions
        .list({ includeArchived: true })
        .missions.filter((m) => {
          const x = m as { state?: string; archived?: boolean | null; updated_at?: string };
          // open, or ended/archived but changed in the last day (the store's own clock: the ledger events of a replay carry old times)
          return (!x.archived && x.state !== "done" && x.state !== "failed" && x.state !== "stopped") || now - Date.parse(x.updated_at ?? "") < 24 * 3600 * 1000;
        })
        .map((m) => m.mission_id),
    );
  };
  // One mission's events from the ledger (own and replicated), for a page that asks for a mission that left memory: the chat and the board share one scan.
  type MissionScan = { chat: MissionLedgerEvent[]; kanban: MissionLedgerEvent[] };
  let lastScan: { mission_id: string; p: Promise<MissionScan> } | null = null;
  const scanMission = (mission_id: string): Promise<MissionScan> => {
    if (lastScan?.mission_id === mission_id) return lastScan.p;
    const p = (async (): Promise<MissionScan> => {
      const taskIds = new Set(taskStore.list({ mission_id }).map((t) => t.task_id));
      const out: MissionScan = { chat: [], kanban: [] };
      const requests = new Set<string>();
      const decided: MissionLedgerEvent[] = [];
      const take = (ev: MissionLedgerEvent): void => {
        const q = (ev.payload ?? {}) as Record<string, unknown>;
        if (q.mission_id === mission_id && typeof q.task_id === "string") taskIds.add(q.task_id);
        if (chat.missionOf(ev as never) === mission_id) out.chat.push(ev);
        const mine = q.mission_id === mission_id || (typeof q.task_id === "string" && taskIds.has(q.task_id));
        if (ev.kind === "approval_decided" || ev.kind === "approval_expired") decided.push(ev);
        else if (mine) {
          out.kanban.push(ev);
          if (ev.kind === "approval_requested" && typeof q.request_id === "string") requests.add(q.request_id);
        }
      };
      for (let from = 1; ; ) {
        const batch = await port.ledgerRead(from, READ_BATCH, MISSION_KINDS);
        for (const ev of batch) (from = Math.max(from, ev.seq + 1), take(ev));
        if (batch.length < READ_BATCH) break;
      }
      if (port.ledgerReadImported) {
        for (let from = 1; ; ) {
          const batch = await port.ledgerReadImported(from, READ_BATCH, MISSION_KINDS);
          for (const ev of batch) {
            from = Math.max(from, (ev.import_seq ?? 0) + 1);
            if (!skipImported(ev.kind)) take(ev);
          }
          if (batch.length < READ_BATCH) break;
        }
      }
      for (const ev of decided) if (requests.has(String(((ev.payload ?? {}) as Record<string, unknown>).request_id))) out.kanban.push(ev);
      return out;
    })();
    lastScan = { mission_id, p };
    p.catch(() => {
      if (lastScan?.p === p) lastScan = null;
    });
    setTimeout(() => {
      if (lastScan?.p === p) lastScan = null;
    }, 15_000).unref?.();
    return p;
  };
  const projection = new KanbanProjection({ isOpen: (m) => openIds.has(m), load: async (m) => (await scanMission(m)).kanban as never });
  // R111: card window ids Kheira's clean-up dropped stay dropped after a restart (the ledger replay would bring them back).
  const clearedFile = ctx.stateDir ? path.join(ctx.stateDir, "cleared-card-panes.json") : null;
  if (clearedFile) {
    try {
      const v = JSON.parse(fs.readFileSync(clearedFile, "utf8")) as unknown;
      if (Array.isArray(v)) projection.restoreClearedPanes(v.filter((x): x is string => typeof x === "string"));
    } catch { /* first run */ }
  }
  const kanban = createKanbanHandler({ projection });
  // Alert rows (E29 notifications, decision 8): kept in memory for reads, written as a `notification` ledger
  // event on the overlord (replayed into memory on restart), and an open row holds its task's card in Needs you.
  const memRows = memoryNotifications();
  const eventTask = new Map<string, string>(); // event_id -> task_id of chat events, to place an alert row's card
  const notifications: NotificationsPort = {
    get: memRows.get,
    put: async (row) => {
      await memRows.put(row);
      await append([{ kind: "notification" as LedgerAppendEventInput["kind"], payload: row, sensitivity: "internal" }]);
      const task_id = eventTask.get(row.event_id);
      if (task_id) projection.setOpenAction(task_id, `alert:${row.id}`, row.state === "open" ? `ev:${row.event_id}` : null);
    },
  };
  const alerts = new Alerts({
    notifications,
    interests: (mission_id) => {
      try {
        return missions.get({ mission_id }).mission.interests ?? [];
      } catch {
        return [];
      }
    },
  });
  const claimedBy = (task_id: string): string | null => taskStore.runs(task_id).find((r) => r.state === "running" || r.state === "claimed")?.claimed_by ?? null;
  const chatTasks = {
    get: (task_id: string) => {
      const t = taskStore.get(task_id);
      return t ? chatTask(t, claimedBy(task_id)) : null;
    },
    list: (mission_id: string) => taskStore.list({ mission_id }).map((t) => chatTask(t, claimedBy(t.task_id))),
    create: (p: Parameters<FleetTasks["create"]>[0]) => tasks.create(p) as Promise<{ task: { task_id: string } }>,
  };
  const fleetSend = { send: (msg: { kind: string; to: string; payload: unknown }) => port.call("fleet.send", msg) };

  // Scenario 6 / spec 011 decision 6: a capability gap -> ONE build task for the minion that hit it (gap handler),
  // its change.propose -> the changes service (fleet.db, shared with the fleet memory), the owner's approve ->
  // change_decided -> rollout (mission_change, push to the mission's minions, re-issue the waiting task).
  const openGaps = new Map<string, { mission_id: string; task_id: string }>(); // minion node id -> gap it builds for
  const changes = wireChangesOverlord({
    port,
    append,
    onError,
    ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}),
    gapOf: (minion) => openGaps.get(minion.replace(/^minion:/, "")),
  });
  const gap = createGapHandler({ append: append as never, tasks: chatTasks as never, fleet: fleetSend as never, now: Date.now });
  const gapsRaised = new Set<string>(); // task ids that already have their mission_capability_gap
  let gapCandidates: TaskBlockedGap[] = [];
  const rollout = createRollout({
    fleetmem: { store: changes.memory, fleet: fleetSend },
    tasks: chatTasks as never,
    append: append as never,
    fleet: fleetSend as never,
  });

  /**
   * v1.1.1 D19 (R195): the mission chat POST (no `to`) of the mission's done words ("the mission is done") ends the mission as the owner's
   * confirm (ownerConfirm) before the owner's line is kept, so the step-answer path below finds nothing waiting; the plain line follows it.
   */
  class OwnerWordsChat extends MissionChat {
    override async post(mission_id: string, body: { text: string; to?: string; resume?: boolean }, by: string) {
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (body?.to || missionWordOf(text) !== "done") return super.post(mission_id, body, by);
      let said: string | null;
      try {
        said = (await ownerConfirm(mission_id, by))?.said ?? null;
      } catch (err) {
        said = `I could not end the mission: ${err instanceof Error && err.message ? err.message : String(err)}`;
      }
      const msg = await super.post(mission_id, body, by);
      if (said) await sayInChat(mission_id, said);
      return msg;
    }
  }
  /** R195: one plain line from the mission in its own chat (the ledger's mission_msg, applied to the chat at once). */
  const sayInChat = async (mission_id: string, text: string): Promise<void> => {
    const payload = { mission_id, msg_id: `owner-word:${randomUUID().slice(0, 12)}`, from: "mission", text, at: new Date().toISOString() };
    const [r] = await append([{ kind: "mission_msg" as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" }]);
    await chat.apply({ seq: r?.seq ?? 0, event_id: r?.event_id ?? payload.msg_id, kind: "mission_msg", payload } as never);
  };
  const chat = new OwnerWordsChat({
    append,
    fleet: fleetSend as never,
    tasks: chatTasks as never,
    approvals: {
      decide: (id, p) =>
        id.startsWith("change:")
          ? changes.decide(id, { decision: p.decision, ...(p.note ? { note: p.note } : {}), by: p.by })
          : port.call("approvals.decide", { id, decision: p.decision, reason: p.note ?? "" }),
    },
    alerts,
    // main-machine steps are assigned minion:<own node id>; the core cannot send to itself, so the local runner takes the steer
    selfNode: () => {
      if (!selfIdCache) void getSelfId();
      return selfIdCache || undefined;
    },
    localSteer: async (p) => {
      if (!local) throw new Error("this machine has no mission runner for its own tasks");
      await local.runner.steer(p as never);
    },
    // R113m: "stop mission" in chat ends every running step on every machine (the same stop as the Operation page's Stop button)
    stopMission: async (mission_id, by) => {
      const r = await stopRunningMission(mission_id, by);
      return { said: r.said };
    },
    // R155: a bare Stop in the mission chat ends the mission as well as telling the runner
    stopIfOpen: (mission_id, by) => stopIfOpen(mission_id, by),
    // v1.1.1 D14: "retry" / "skip" answer the CURRENT run's step that waits for Retry / Skip / Stop (its block of kind question)
    waitingTask: (mission_id) => waitingStep(mission_id),
    // D14: the reply names the machine as the owner knows it ("Retrying step 2 on effibit01."), never its node id
    machineName: (node) => planMachines()[node],
    // v1.1.1 D18 (R193): the main machine is named by this computer's name, never "main machine" or its node id
    selfName: () => os.hostname() || undefined,
    // R193: GET chat/agents lists the current run's tasks only (15 old runs were 15 Talk to entries)
    currentRun: (mission_id, task_id) => ofCurrentRun(mission_id, task_id),
    // v1.2.0 M10 (R206): open missions and ended ones touched in the last day stay in memory; an older one is read from the ledger when a page asks
    isOpen: (m) => openIds.has(m),
    load: async (m) => (await scanMission(m)).chat as never,
  });
  const judge = new GoalJudge({ missions: missions as never, append });
  // Operations pages (spec 010 T121): machines and approvals, routed before the mission handlers.
  /** R140: machine names by node id, as the fleet last said (the plan's approval text names machines, not ids). */
  const nodeNames = new Map<string, string>();
  const rememberNames = <T,>(st: T): T => {
    const nodes = (st as { nodes?: Array<{ node_id?: unknown; name?: unknown; host?: unknown }> } | null)?.nodes;
    if (Array.isArray(nodes)) for (const n of nodes) {
      const name = typeof n?.name === "string" && n.name ? n.name : typeof n?.host === "string" && n.host ? n.host : undefined;
      if (typeof n?.node_id === "string" && name) nodeNames.set(n.node_id, name);
    }
    return st;
  };
  const ops = createOps({ fleetStatus: () => port.call("fleet.status", {}), kanban: projection, chat });

  // the planner may assign a step to the main machine (card t_9ecd4077): fleet.status plus the overlord's own row
  // R73: the trust wiring (wireTrustOverlord, below) owns the modes; fan-out and chat work read them through this late binding
  // so EVERY task body carries the mission's effective mode (the minion cannot learn a mode chosen before any task existed otherwise).
  let trustModes: Modes | undefined;
  // R112d: another machine's learned skills come over the fleet channel (plan/skills_remote.ts; wire_ui_overlord.ts owns the ask, wire_ui_minion.ts the answer).
  // ctx.minionSkills overrides it (tests). The handle is bound late: wireUiOverlord runs further down.
  let uiAskSkills: AskSkills | null = null;
  const askSkills: AskSkills = ctx.minionSkills ?? ((node, app) => (uiAskSkills ? uiAskSkills(node, app) : Promise.reject(new Error("the fleet is not ready"))));
  // R122: which run of each mission this is (1 = the first; each set-up-again adds one), counted from the ledger's done|failed -> draft moves, so a
  // restart that replays the ledger gets the same numbers. The tasks of a run and the step results they send carry their run, so a rerun's
  // report holds only its own steps and its tasks never reuse the first run's keys.
  const runsOf = new Map<string, number>();
  const runNow = (mission_id: string): number => runsOf.get(mission_id) ?? 1;
  const taskRun = new Map<string, number>();
  const preCounted = new Map<string, number>(); // reruns counted by startRerun whose ledger move the poll has not seen yet
  /** D12: a task of the mission's current run (taskRun is filled from the ledger; a task not seen yet counts as the current run's). */
  const ofCurrentRun = (mission_id: string, task_id: string): boolean => (taskRun.get(task_id) ?? runNow(mission_id)) === runNow(mission_id);
  /** R50: a chat watch job (body.watch) runs until the owner stops it: a monitor beside the run, not a run of steps. */
  const isWatchTask = (task_id: string): boolean => {
    try {
      return !!(JSON.parse(taskStore.get(task_id)?.body ?? "{}") as { watch?: unknown }).watch;
    } catch {
      return false;
    }
  };
  /**
   * D12: the run of the mission still running (a claimed, running or blocked task of its current run), else undefined. A watch job that
   * is only watching does not count (the owner may still add work beside it, R50); one blocked on the owner does.
   */
  const busyRun = (mission_id: string): number | undefined =>
    consumer
      .taskStates(mission_id)
      .some((r) => !r.final && (r.state === "blocked" || ((r.state === "claimed" || r.state === "running") && !isWatchTask(r.task_id))) && ofCurrentRun(mission_id, r.task_id))
      ? runNow(mission_id)
      : undefined;
  const planDeps = {
    runOf: runNow,
    busyRun,
    missions: missions as never,
    get modes() {
      return trustModes;
    },
    fleetStatus: planningFleetStatus({ fleetStatus: () => port.call("fleet.status", {}).then(rememberNames), hello: () => port.call("core.hello", {}), hasPanes: () => !!ctx.localPanes }),
    tasks: tasks as never,
    // R112b review fix: the planner sees each machine's working skills (name, inputs, goal) for the mission's apps
    // a machine that does not answer is left out and the owner is told so once, in plain words (the plan goes on without its skills)
    appAbilities: (p: { apps: AppRecord[]; minions: MinionInfo[]; mission_id?: string }) =>
      collectAppAbilities(
        overlordAskSkills({
          isSelf: async (node: string) => node === "overlord" || node === (await getSelfId()),
          local: (app) => nodeLearnSkillCard(app),
          remote: askSkills,
        }),
        {
          ...(ctx.abilitiesTimeoutMs ? { timeoutMs: ctx.abilitiesTimeoutMs } : {}),
          onSilent: (m) => {
            if (p.mission_id && ctx.stateDir) void postMissionChatLine(ctx.stateDir, p.mission_id, `I could not ask ${m.name || m.node_id} what it has learned (it did not answer), so I planned this without its saved skills.`).catch(() => {});
          },
        },
      )(p),
    // D28/D32: a failed plan's reason goes into the mission's chat history, once
    say: async (mission_id: string, text: string) => {
      if (ctx.stateDir) await postMissionChatLine(ctx.stateDir, mission_id, text);
    },
    // R158: the planner reads its own lessons for the mission's apps, and a started step carries how its app showed it done before
    plannerLessons: (apps: string[]) => plannerJournal?.lessonsFor(apps) ?? [],
    // R171 (R170's chat part): the owner's Agent Chat instructions for the mission reach the planner, and are kept as owner lessons.
    // R200 F9: every chat is its own file under <state>/assist-chats/; the one reader also reads an assist.json not moved yet.
    ownerNotes: (mission_id: string) => {
      if (!ctx.stateDir) return [];
      try {
        return ownerChatNotes(readAssistChatsSync(ctx.stateDir), mission_id);
      } catch {
        return [];
      }
    },
    rememberOwner: (apps: string[], said: { changes: string[]; notes: string[] }) => {
      const items = [...said.changes.map((text) => ({ text, from: "change" as const })), ...said.notes.map((text) => ({ text, from: "chat" as const }))];
      for (const app of apps) plannerJournal?.rememberOwner(app, items);
    },
    learnedShows: (app: string, step: { instruction: string; goal?: string; done_when?: string }) => plannerJournal?.learnedShows(app, step) ?? [],
  };
  let selfIdCache = "";
  const getSelfId = async (): Promise<string> => {
    if (selfIdCache) return selfIdCache;
    const st = (await port.call<{ node_id?: unknown }>("fleet.status", {}).catch(() => ({}))) as { node_id?: unknown } | null;
    const hello = (await port.hello().catch(() => undefined)) as { node_id?: string } | undefined;
    selfIdCache = (typeof st?.node_id === "string" && st.node_id) || hello?.node_id || "";
    return selfIdCache;
  };
  void getSelfId(); // primes the id MissionChat.selfNode reads

  const webErr = (err: unknown): never => {
    if (err instanceof MissionWebError) throw err;
    const code = (err as { code?: unknown })?.code;
    throw new MissionWebError(typeof code === "string" ? code : "E_BAD_REQUEST", err instanceof Error ? err.message : String(err));
  };
  /** R87: the node a blocked task ran on: the machine that claimed it, else the one it was assigned to. */
  const nodeOfTask = (task_id: string): string => {
    const t = taskStore.get(task_id);
    const claimed = taskStore.runs(task_id).at(-1)?.claimed_by;
    return claimed || (t?.assignee.startsWith("minion:") ? t.assignee.slice("minion:".length) : "") || blockInfo.get(task_id)?.node || "";
  };
  /** R87: a task of the mission waits for an owner approval: an R73 run approval, or a machine's "Waiting for the owner's approval" progress line. */
  const approvalOf = (mission_id: string): { task_id: string; node: string } | undefined => {
    // D12: only the current run's approval; an older run's can never be the one the owner answers
    const run = runApprovals.pending(mission_id).find((r) => ofCurrentRun(mission_id, r.task_id));
    if (run) return { task_id: run.task_id, node: run.minion };
    for (const t of taskStore.list({ mission_id })) {
      if (!ofCurrentRun(mission_id, t.task_id)) continue;
      if ((t.state === "claimed" || t.state === "running") && /^Waiting for the owner's approval/.test(t.last_progress ?? "")) return { task_id: t.task_id, node: nodeOfTask(t.task_id) };
    }
    return undefined;
  };
  /** R87: why a blocked mission is blocked; undefined for any other state. */
  const blockFor = (mission: { mission_id: string; state: string }): MissionBlock | undefined => {
    if (mission.state !== "blocked") return undefined;
    const blocked: BlockedTask[] = consumer
      .taskStates(mission.mission_id)
      // D12: only the current run's question (a 9 Dec one never comes back); times compared as times, not text
      .filter((r) => r.state === "blocked" && !r.final && ofCurrentRun(mission.mission_id, r.task_id))
      .sort((a, b) => byTime(a.updated_at, b.updated_at))
      .map((r) => {
        const i = blockInfo.get(r.task_id);
        return { task_id: r.task_id, reason: r.block_reason ?? i?.reason ?? "blocked", ...(i?.detail ? { detail: i.detail } : {}), ...(i?.step !== undefined ? { step: i.step } : {}), ...(i?.steps !== undefined ? { steps: i.steps } : {}), node: nodeOfTask(r.task_id) };
      });
    const waiting = approvalOf(mission.mission_id);
    const b = blockOf({ state: "blocked", ...(offlineBlocked.has(mission.mission_id) ? { reason: "A machine is offline. The mission goes on when it is back." } : {}), blocked, ...(waiting ? { approval: waiting } : {}) });
    return b;
  };
  const withBlock = <M extends { mission_id: string; state: string }>(m: M): M & { block?: MissionBlock } => {
    const block = blockFor(m);
    return block ? { ...m, block } : m;
  };
  const machineName = async (node: string): Promise<string> => {
    try {
      const st = rememberNames(await port.call("fleet.status", {})) as { nodes?: Array<{ node_id?: string; name?: string }> } | null;
      return st?.nodes?.find((n) => n.node_id === node)?.name || node;
    } catch {
      return node;
    }
  };
  /**
   * R140 / v1.0.12 review: the machine names a plan card shows, by node id. The main machine's own node (Ryzen's n-local, fleet.ts
   * selfRunner) is often not a row of fleet.status, so it is named by this computer's host name, never by its id.
   */
  const planMachines = (): Record<string, string> => {
    const names: Record<string, string> = Object.fromEntries(nodeNames);
    const host = os.hostname();
    if (selfIdCache && !names[selfIdCache] && host) names[selfIdCache] = host;
    return names;
  };
  const planAndPost = async (missionId: string): Promise<void> => {
    const runTurn = ctx.runTurn;
    if (!runTurn) return;
    const out = await planMission({ ...(planDeps as never), runTurn, planned_by: "overlord" }, missionId);
    if (out.state === "planned" && ctx.chatApprovals?.postPlan) {
      await getSelfId().catch(() => "");
      const { mission, tasks: rows } = missions.get({ mission_id: missionId });
      ctx.chatApprovals.postPlan({
        mission_id: missionId,
        revision: mission.plan_revision,
        title: mission.name || mission.objective || mission.text,
        steps: [...rows].sort((a, b) => a.step_no - b.step_no),
        changes: ownerChangesOf(mission.text),
        // v1.0.12 review: the re-plan card names machines too (before: "Machine: n-local" on Ryzen)
        ...(Object.keys(planMachines()).length > 0 ? { machines: planMachines() } : {}),
      });
    }
  };
  /**
   * R113h: Start on a planned mission shows the plan as the chat's one plan card (kept if one for this revision already waits, else posted)
   * and waits for its Approve. False when nothing was asked: not planned, or no chat to ask in.
   */
  const askPlanApproval = (missionId: string): boolean => {
    const chat = ctx.chatApprovals;
    if (!chat?.postPlan) return false;
    const { mission, tasks: rows } = missions.get({ mission_id: missionId });
    if (mission.state !== "planned") return false;
    const waiting = chat.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === missionId && m.approval.revision === mission.plan_revision && m.approval.state === "pending");
    if (!waiting) {
      chat.postPlan({
        mission_id: missionId,
        revision: mission.plan_revision,
        title: mission.name || mission.objective || mission.text,
        steps: [...rows].sort((a, b) => a.step_no - b.step_no),
        changes: ownerChangesOf(mission.text),
        // R140: the plan names machines by name (planning read the fleet just before)
        ...(Object.keys(planMachines()).length > 0 ? { machines: planMachines() } : {}),
      });
    }
    return true;
  };
  /**
   * R122: set an ended mission (done, or stopped) up again: the SAME mission goes back to draft (no copy), keeping its objective, apps and
   * earlier reports. The run is counted at once, so the next plan and its task keys already know it.
   */
  const startRerun = async (missionId: string, by: string): Promise<{ mission: unknown }> => {
    const r = await missions.rerun({ mission_id: missionId, by });
    // counted now (the next plan and its task keys need the new run at once); the poll will see the same move on the ledger and must not count it again
    runsOf.set(missionId, runNow(missionId) + 1);
    preCounted.set(missionId, (preCounted.get(missionId) ?? 0) + 1);
    return r;
  };
  ctx.chatApprovals?.setPlanHandler?.(async ({ mission_id, decision, by, note }) => {
    const actor = by ? (by.startsWith("human:") ? by : `human:${by}`) : "owner";
    if (decision === "approve") {
      await missionStart(planDeps as never, { mission_id, by: actor, plan_approved: true });
      return;
    }
    if (decision === "change") {
      const cur = missions.get({ mission_id }).mission;
      const nextText = `${cur.text}\n\nOwner change: ${note ?? ""}`.trim();
      await missions.update({ mission_id, text: nextText, by: actor });
      await planAndPost(mission_id);
      return;
    }
    await missions.archive({ mission_id, by: actor, reason: "cancelled by owner" });
  });
  /** R113m: an attached tab of the owner's own browser (the add-on names its panes x-<n>-...): a mission's stop or archive never closes one. */
  const isAttachedTabPane = (pane_id: string): boolean => /^x-\d+-/.test(pane_id);
  /** R113m: a way to cancel each task of a mission once, on the machine that runs it (this machine's own runner, or a task.cancel over the fleet). */
  const emitLog = ctx.log ?? writeLogLine;
  const taskCanceller = async (reason: string, by?: string) => {
    const selfId = await getSelfId();
    const isSelf = (node: string | null | undefined): boolean => !node || node === "overlord" || (selfId !== "" && node === selfId);
    const cancelled = new Set<string>();
    const cancelTask = async (taskId: string, node: string | null | undefined) => {
      if (!node || cancelled.has(`${taskId}\0${node}`)) return;
      cancelled.add(`${taskId}\0${node}`);
      if (isSelf(node)) await local?.cancelTask(taskId, reason).catch(onError);
      else await port.call("fleet.send", { kind: "task.cancel", to: node, payload: { task_id: taskId, reason } }).catch(onError);
    };
    /**
     * Every task of the mission that is not finished, on every machine. R127: the task also ends here, in this machine's task queue
     * (blocked "cancelled"), so it is never sent again: before, only the machine was asked, and a task whose turn did not come back
     * stayed running here; when that machine restarted, its lease ran out and the queue sent the archived mission's task again
     * (and a live mission's task waited behind it). A blocked task is told too (its machine may still be running it).
     */
    const cancelAll = async (missionId: string) => {
      emitLog({ level: "info", msg: "mission run ended", mission_id: missionId, run: runNow(missionId), reason, by: by ?? "overlord" });
      for (const t of taskStore.list({ mission_id: missionId })) {
        if (t.state === "done" || t.state === "accepted") continue;
        const runs = taskStore.runs(t.task_id);
        const activeRun = runs.find((r) => r.state === "running" || r.state === "claimed");
        if (t.state !== "blocked") {
          await tasks.record("task_blocked", { task_id: t.task_id, ...(activeRun ? { run_id: activeRun.run_id } : {}), block_reason: BLOCK_CANCELLED, detail: reason }).catch(onError);
        }
        const nodes = new Set<string>();
        for (const r of runs) if (r.claimed_by) nodes.add(r.claimed_by);
        if (t.assignee.startsWith("minion:")) nodes.add(t.assignee.slice("minion:".length));
        if (activeRun?.claimed_by) await cancelTask(t.task_id, activeRun.claimed_by);
        for (const node of nodes) await cancelTask(t.task_id, node);
      }
      for (const [col, cards] of Object.entries(projection.board(missionId).columns)) {
        for (const card of cards) if (col !== "done" && card.minion) await cancelTask(card.task_id, card.minion);
      }
    };
    return { isSelf, cancelTask, cancelAll };
  };
  /**
   * R113m: the owner stops a RUNNING mission (chat "stop mission", the Operation page's Stop, POST /mission/api/<id>/stop). Every step that is
   * not finished is cancelled on every machine at once; the mission ends failed with a "stopped by" reason, which ends it for the machines
   * (D48: each closes only the windows THIS mission opened: the owner's attached tabs and opened apps stay) and makes the single end report
   * (R112f) say it was stopped and what was done.
   */
  const STOPPED_SAID = "I stopped the mission on every machine. Your attached tabs and the apps you opened are still open. The end report says what was done.";
  const stopRunningMission = async (missionId: string, actor: string): Promise<{ mission_id: string; state: "failed"; reason: string; said: string }> => {
    const { mission } = missions.get({ mission_id: missionId });
    if (mission.state !== "running") throw new MissionWebError("E_CONFLICT", "The mission is not running, so there is nothing to stop.");
    const login = actor.replace(/^human:/, "") || "the owner";
    const reason = stopReason(login, "the mission was stopped while it was running");
    const { cancelAll } = await taskCanceller(reason, actor);
    await cancelAll(missionId);
    await missions.transition({ mission_id: missionId, to: "failed", reason, by: actor });
    return { mission_id: missionId, state: "failed", reason, said: STOPPED_SAID };
  };
  /**
   * R155: the owner's bare Stop in a mission's chat (Agent Chat to a machine or the Mission agent, or the mission chat) ends the mission itself:
   * a running one is stopped as the Stop button does it, a blocked one (a step waiting for Retry / Skip / Stop, a cap, an error) is stopped through
   * its block. Null when the mission is neither running nor blocked: there is nothing to end. Before, the Stop only reached the machine's runner
   * or its model ("Stopped - nothing was changed on screen") and the mission stayed running until it was archived.
   */
  const stopIfOpen = async (missionId: string, actor: string): Promise<{ said: string } | null> => {
    const { mission } = missions.get({ mission_id: missionId });
    if (mission.state === "running") return { said: (await stopRunningMission(missionId, actor)).said };
    if (mission.state !== "blocked") return null;
    await web.stopMission!(missionId, actor);
    return { said: STOPPED_SAID };
  };
  /** D12: the plain words while the mission's run is still running, else null (the chat helper hands nothing out then). */
  const runBusy = (mission_id: string): string | null => {
    const run = busyRun(mission_id);
    return run === undefined ? null : runStillRunningText(run, missionPlainName(missions.get({ mission_id }).mission as never));
  };
  /** v1.1.1 D14: the current run's step that waits for the owner's Retry / Skip / Stop (the mission's block of kind question), else undefined. */
  const waitingStep = (mission_id: string): { task_id: string; step?: number } | undefined => {
    try {
      const block = blockFor(missions.get({ mission_id }).mission as never);
      return block?.kind === "question" && block.task_id ? { task_id: block.task_id, ...(block.step ? { step: block.step } : {}) } : undefined;
    } catch {
      return undefined;
    }
  };
  /**
   * v1.1.1 D14 (R194, design decision 8): the owner's words typed in the mission's own chat (Agent Chat with that mission) that answer the
   * waiting step: sent the mission chat's steer way (MissionChat.answerWaiting -> task.steer -> the runner; the main machine's own runner for
   * n-local), never to a model. The plain line to say back, or null when they are no answer or no step waits.
   */
  const missionAct = async (mission_id: string, words: string, by: string): Promise<string | null> => {
    const actor = by.startsWith("human:") ? by : `human:${by}`;
    const word = missionWordOf(words);
    // v1.1.1 D19 (R195): "the mission is done" / "mission successful" / "it worked" end the mission as confirmed by the owner
    if (word === "done") return (await ownerConfirm(mission_id, actor))?.said ?? null;
    const named = word ? wordStep(word) : undefined;
    const w = word?.startsWith("worked:") ? waitingStep(mission_id) : undefined;
    if (w?.step !== undefined && named !== undefined && named !== w.step) {
      // R195: only the step that waits can be confirmed by the owner's word; one they skipped stays not done
      return workedNotWaitingLine({ named, waiting: w.step, skipped: skippedInRun(mission_id, named) });
    }
    return (await chat.answerWaiting(mission_id, words, actor))?.said ?? null;
  };
  /** R195: the owner skipped step n of the mission's current run (its results so far say so). */
  const skippedInRun = (mission_id: string, n: number): boolean =>
    [...(stepResultsByMission.get(`${mission_id}#${runNow(mission_id)}`)?.values() ?? [])].some((rs) => rs.some((r) => r.step === n && r.skipped));
  /**
   * v1.1.1 D19 (R195, Cheng 10 Dec: "I should be able to say the mission is successful thru the chat agent and not always saying cannot
   * confirm mission objectives which will not learn"). The owner's word that the mission is done: a step that waits for the owner is answered
   * "worked" first (the runner confirms it by the owner and keeps its recording as a working skill), every open task is cancelled on every
   * machine (taskCanceller), the mission moves to judging and the owner's mission_goal_confirmed ends it done (judge/confirm.ts ownerConfirm);
   * the end report says "Objective met (confirmed by the owner)." The planner journal hears the run's steps as confirmed tries (a step the
   * owner skipped stays skipped). Null when the mission is not running, blocked or judging.
   */
  const ownerConfirm = async (mission_id: string, by: string): Promise<{ said: string } | null> => {
    const actor = by.startsWith("human:") ? by : `human:${by}`;
    const { mission } = missions.get({ mission_id });
    if (mission.state !== "running" && mission.state !== "blocked" && mission.state !== "judging") return null;
    const name = missionPlainName(mission as never) || "The mission";
    const w = waitingStep(mission_id);
    if (w) await chat.answerWaiting(mission_id, w.step !== undefined ? `step ${w.step} worked` : "it worked", actor).catch(onError);
    if (mission.state !== "judging") {
      const reason = "the owner said the mission is done";
      await (await taskCanceller(reason, actor)).cancelAll(mission_id);
      if (mission.state === "blocked") await missions.transition({ mission_id, to: "running", reason, by: actor });
      await missions.transition({ mission_id, to: "judging", reason, by: actor });
    }
    await judge.ownerConfirm(mission_id, {}, actor);
    journalOwnerConfirmed(mission_id);
    return { said: `${name} is done: confirmed by you. What this run did is kept as working steps for next time.` };
  };
  /** R195: the current run's steps the check did not fully confirm (not done, or done with doubt) go to the planner journal as confirmed by the owner. */
  const journalOwnerConfirmed = (mission_id: string): void => {
    if (!plannerJournal) return;
    const byTask = stepResultsByMission.get(`${mission_id}#${runNow(mission_id)}`);
    if (!byTask) return;
    try {
      const rows = missions.get({ mission_id }).tasks;
      for (const [task_id, results] of byTask) {
        const known = appOfTask(task_id);
        if (!known.app) continue;
        const owned = results
          .filter((r) => !r.skipped && (!r.confirmed || r.doubt) && r.watch === undefined)
          .map(({ doubt: _d, ...r }) => ({ ...r, confirmed: true, by_owner: true, evidence: `confirmed by the owner; ${r.evidence}`.slice(0, 200) }));
        const p = { mission_id, task_id, app: known.app, ...(known.app_name ? { app_name: known.app_name } : {}), nowIso: new Date().toISOString(), heard: new Set<string>() };
        for (const t of stepTriesFromResults(p, rows, owned, isCleanupStep)) plannerJournal.record(t);
      }
    } catch (err) {
      onError(err);
    }
  };
  const missionName = (mission_id: string): string | undefined => {
    try {
      return missionPlainName(missions.get({ mission_id }).mission as never) || undefined;
    } catch {
      return undefined;
    }
  };
  /** D14: the running or claimed task of the mission's current run (the newest), and the machine it works on (as nodeOfTask). */
  const workingTask = (mission_id: string): { task_id: string; node: string } | undefined => {
    const live = taskStore.list({ mission_id }).filter((t) => (t.state === "running" || t.state === "claimed") && ofCurrentRun(mission_id, t.task_id) && !isWatchTask(t.task_id));
    const t = live.at(-1);
    if (!t) return undefined;
    const node = nodeOfTask(t.task_id);
    return node ? { task_id: t.task_id, node } : undefined;
  };
  /** D14: the machine the mission's current run works on, by node id and plain name (the main machine by this computer's host name). */
  const missionMachine = async (mission_id: string): Promise<{ node: string; name: string } | null> => {
    const w = workingTask(mission_id);
    if (!w) return null;
    await getSelfId().catch(() => "");
    const named = planMachines()[w.node];
    return { node: w.node, name: named || (await machineName(w.node)) };
  };
  /** D14: the missions with a running or blocked run; waiting: a step of it waits for the owner's Retry / Skip / Stop. */
  const liveMissions = (): Array<{ mission_id: string; name: string; waiting: boolean }> =>
    missions
      .list({})
      .missions.filter((m) => m.state === "running" || m.state === "blocked")
      .map((m) => ({ mission_id: m.mission_id, name: missionPlainName(m as never), waiting: blockFor(m as never)?.kind === "question" }));
  /** D14: the live mission whose current run works on `node` ("overlord" or nothing: this machine), for an approval that names no mission. */
  const missionOnNode = (node: string | undefined): string | undefined => {
    const self = selfIdCache;
    const want = !node || node === "overlord" ? self : node;
    if (!want) return undefined;
    return liveMissions().find((m) => workingTask(m.mission_id)?.node === want)?.mission_id;
  };
  /**
   * v1.1.1 D18 (R193): the missions that get a Talk to entry in Agent Chat: not achieved (done) and not archived or deleted (missions.list
   * without archived ones; a deleted one is gone). One entry per mission however many runs it had.
   */
  const openMissions = (): Array<{ mission_id: string; name: string; state: string; waiting: boolean }> =>
    missions
      .list({})
      .missions.filter((m) => isOpenMission(m as never))
      .map((m) => ({ mission_id: m.mission_id, name: missionPlainName(m as never), state: m.state, waiting: blockFor(m as never)?.kind === "question" }));
  /**
   * R193: how Agent Chat names a mission's lines: '<machine> · run <n>'. The machine from the line's sender ("minion:<node>", "overlord": this
   * computer, also for Ryzen's own minion n-local) by the names the fleet gave (planMachines); the run from the task (taskRun, filled from the
   * ledger), a line about no task the mission's current run.
   */
  let namesAskedAt = 0;
  const primeNames = (): void => {
    if (Date.now() - namesAskedAt < 30_000) return;
    namesAskedAt = Date.now();
    void port.call("fleet.status", {}).then(rememberNames).catch(() => undefined);
  };
  const missionLineNames = (mission_id: string): MissionLineNames => ({
    machine: (from: string) => {
      const node = from.startsWith("minion:") ? from.slice("minion:".length) : from;
      if (!node || node === "overlord" || node === "mission" || (selfIdCache && node === selfIdCache)) return os.hostname() || undefined;
      const known = planMachines()[node];
      // names come with fleet.status (rememberNames); after a restart none is known yet: ask once, the next poll of the chat has it
      if (!known) primeNames();
      return known || undefined;
    },
    run: (task_id) => (task_id ? (taskRun.get(task_id) ?? runNow(mission_id)) : runNow(mission_id)),
  });
  const planningRun = new Set<string>(); // missions whose new run is being planned now: one plan card, however often it is asked
  /**
   * D12: the owner asked in the mission's chat for a (new) run: never a direct assign. A run still running is refused in plain words;
   * an ended mission is set up again and planned, a draft is planned, a planned one shows its plan card: the run starts when the owner
   * approves that card in the mission's chat (setPlanHandler -> missionStart).
   */
  const planRun = async (mission_id: string, by?: string): Promise<{ said: string }> => {
    const actor = by ? (by.startsWith("human:") ? by : `human:${by}`) : "owner";
    const { mission } = missions.get({ mission_id });
    const name = missionPlainName(mission as never);
    const busy = runBusy(mission_id);
    if (busy) return { said: busy };
    if (mission.state === "running" || mission.state === "blocked") return { said: runStillRunningText(runNow(mission_id), name) };
    if (mission.state === "judging") return { said: `Run ${runNow(mission_id)} of ${name} is being judged now; ask again when it has ended.` };
    const planning = (): { said: string } => ({ said: `I am planning run ${runNow(mission_id)} of ${name}; its plan card will be in this chat. The run starts when you approve it.` });
    if (planningRun.has(mission_id)) return planning();
    if (mission.state === "planned") {
      askPlanApproval(mission_id); // the plan card of this revision, posted once
      return { said: `The plan of ${name} is in this chat. The run starts when you approve it.` };
    }
    if (mission.state === "done" || mission.state === "failed") await startRerun(mission_id, actor);
    planningRun.add(mission_id);
    planAndPost(mission_id).catch(onError).finally(() => planningRun.delete(mission_id));
    return planning();
  };
  const web: MissionWebService & {
    runBusy: typeof runBusy;
    planRun: typeof planRun;
    missionAct: typeof missionAct;
    missionName: typeof missionName;
    missionMachine: typeof missionMachine;
    liveMissions: typeof liveMissions;
    missionOnNode: typeof missionOnNode;
    openMissions: typeof openMissions;
    missionLineNames: typeof missionLineNames;
  } = {
    listMissions: (opts) => missions.list(opts?.includeArchived ? { includeArchived: true } : {}).missions.map((m) => withBlock(m as never)) as never,
    async createMission(input, actor) {
      try {
        const created = await missions.create({ text: input.text, name: input.name, fields: input.fields as never, by: actor });
        // Spec 009: create -> the overlord agent plans (mission_planned) -> owner reviews -> start. Fire and forget.
        const id = (created as { mission?: { mission_id?: string } }).mission?.mission_id;
        if (id) planAndPost(id).catch(onError);
        return created as never;
      } catch (err) {
        return webErr(err);
      }
    },
    getPlan(missionId) {
      try {
        const { mission, tasks: rows } = missions.get({ mission_id: missionId });
        const steps = [...rows].sort((a, b) => a.step_no - b.step_no) as never as Array<Record<string, unknown>>;
        return { mission: withBlock(mission as never) as never, plan: mission.plan_revision > 0 ? ({ mission_id: missionId, revision: mission.plan_revision, steps } as never) : null };
      } catch (err) {
        if ((err as { code?: unknown })?.code === "E_NOT_FOUND") return null;
        return webErr(err);
      }
    },
    /** Task states and the latest findings, for the Mission agent's brief (R55). */
    missionStatus(missionId: string) {
      return { task_states: consumer.taskStates(missionId), findings: consumer.findings(missionId).slice(-8) };
    },
    async editPlan(input, actor) {
      try {
        const steps = input.steps.map(({ step_no: _n, app_id: _a, task_id: _t, ...rest }) => rest);
        const r = await planEdit(planDeps as never, { mission_id: input.mission_id, steps: steps as never, by: actor });
        return { revision: r.revision, plan: { mission_id: input.mission_id, revision: r.revision, steps: r.steps } as never };
      } catch (err) {
        return webErr(err);
      }
    },
    async startMission(missionId, actor) {
      try {
        // R113h (F2): ONE start rule. A planned mission asks for the same single plan approval the chat uses (the plan card in Agent Chat);
        // Approve then starts it with plan_approved, so no machine asks again for the same plan. With no chat to ask in, Start starts as before.
        const asked = askPlanApproval(missionId);
        if (asked) return { mission_id: missionId, state: "planned", task_ids: [], awaiting_plan_approval: true };
        const r = await missionStart(planDeps as never, { mission_id: missionId, by: actor });
        return { mission_id: missionId, state: r.state as never, task_ids: r.steps.map((s) => s.task_id) };
      } catch (err) {
        return webErr(err);
      }
    },
    /** R50: a chat instruction becomes mission work: ONE task on the machine under the mission (a draft or planned mission starts running). */
    async takeWork(input: { mission_id: string; node: string; machine_name: string; request: WorkRequest; by?: string; nonce?: string }) {
      try {
        const r = await takeWorkTask(planDeps as never, {
          mission_id: input.mission_id,
          assignee: `minion:${input.node}`,
          machine_name: input.machine_name,
          instruction: input.request.instruction,
          ...(input.request.steps ? { steps: input.request.steps } : {}),
          ...(input.request.watch ? { watch: input.request.watch } : {}),
          ...(input.request.report_when ? { report_when: input.request.report_when } : {}),
          by: input.by ?? "owner",
          nonce: input.nonce ?? randomUUID().slice(0, 8),
        });
        return r;
      } catch (err) {
        return webErr(err);
      }
    },
    /** R50: a watch alert is a finding of the mission (the mission agent's brief lists it). */
    async recordFinding(input: { mission_id: string; task_id: string; text: string }) {
      const finding_id = `f_${randomUUID().slice(0, 12)}`;
      const payload = { mission_id: input.mission_id, task_id: input.task_id, finding_id, text: input.text, evidence_refs: [] };
      const receipts = (await append([{ kind: "mission_finding" as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" }])) as unknown as Array<{ event_id?: string; seq?: number }> | undefined;
      // the poll applies the ledger event too (the insert is idempotent by finding_id); apply now so the brief shows it at once
      consumer.apply({ seq: receipts?.[0]?.seq ?? 0, event_id: receipts?.[0]?.event_id ?? finding_id, kind: "mission_finding", payload } as never);
      return { finding_id };
    },
    /** R50: stop a chat job's task on its machine. */
    async cancelWorkTask(task_id: string, node: string) {
      const selfId = await getSelfId();
      if (!node || node === "overlord" || (selfId !== "" && node === selfId)) await local?.cancelTask(task_id).catch(onError);
      else await port.call("fleet.send", { kind: "task.cancel", to: node, payload: { task_id, reason: "the owner said stop" } }).catch(onError);
      // The watch is over: close its task as done so the mission can move on to judging (while it ran the task stayed running).
      const t = taskStore.get(task_id);
      const openRun = taskStore.runs(task_id).filter((r) => r.state !== "ended").pop();
      if (t && t.mission_id && t.state !== "done") {
        await tasks.record("task_result", { task_id, ...(openRun ? { run_id: openRun.run_id } : {}), mission_id: t.mission_id, outcome: "done", text: "The watch ended." }).catch(onError);
      }
    },
    /** R87: Continue a mission blocked by a cap or an error: the same task goes back to the same machine, from the step it stopped at. */
    async continueMission(missionId, actor) {
      try {
        const { mission } = missions.get({ mission_id: missionId });
        const block = blockFor(mission as never);
        if (!block) throw new MissionWebError("E_CONFLICT", "This mission is not blocked: there is nothing to continue.");
        if (block.kind === "approval") throw new MissionWebError("E_CONFLICT", APPROVAL_REFUSAL);
        if (block.kind === "question") throw new MissionWebError("E_CONFLICT", QUESTION_REFUSAL); // R155: the step still runs; the owner answers in the chat
        const old = taskStore.get(block.task_id);
        if (!old) throw new MissionWebError("E_CONFLICT", "Nothing to continue: the task that stopped is gone.");
        const login = actor.replace(/^human:/, "") || "the owner";
        const r = await continueBlocked(
          { tasks: tasks as never },
          { mission_id: missionId, block, task: { task_id: old.task_id, title: old.title, assignee: old.assignee, body: old.body, app: old.app }, nonce: randomUUID().slice(0, 8) },
        );
        markTakenOver(old.task_id);
        const machine = await machineName(r.node);
        await missions.transition({ mission_id: missionId, to: "running", reason: continueText(login, r.step, machine), by: actor });
        return { mission_id: missionId, state: "running" as never, task_id: r.task_id, node: r.node, step: r.step, steps: r.steps };
      } catch (err) {
        return webErr(err);
      }
    },
    stopIfOpen, // R155
    ownerConfirm, // v1.1.1 D19 (R195)
    runBusy, // D12
    planRun, // D12
    missionAct, // D14
    missionName, // D14
    missionMachine, // D14
    liveMissions, // D14
    missionOnNode, // D14
    openMissions, // D18
    missionLineNames, // D18
    /** R87: stop a blocked mission: it ends failed with the reason; the end push closes its panes (applyEvent sees the end state). */
    async stopMission(missionId, actor) {
      try {
        const { mission } = missions.get({ mission_id: missionId });
        if (mission.state === "running") {
          const r = await stopRunningMission(missionId, actor);
          return { mission_id: r.mission_id, state: r.state as never, reason: r.reason };
        }
        const block = blockFor(mission as never);
        if (!block) throw new MissionWebError("E_CONFLICT", "This mission is not running or blocked: there is nothing to stop.");
        if (block.kind === "approval") throw new MissionWebError("E_CONFLICT", APPROVAL_REFUSAL);
        const login = actor.replace(/^human:/, "") || "the owner";
        const reason = stopReason(login, block.text);
        await (await taskCanceller(reason, actor)).cancelAll(missionId); // R127: its tasks end everywhere too, never sent again
        await missions.transition({ mission_id: missionId, to: "failed", reason, by: actor });
        return { mission_id: missionId, state: "failed" as never, reason };
      } catch (err) {
        return webErr(err);
      }
    },
    async archiveMission(missionId, actor) {
      try {
        const by = actor || "overlord";
        const { mission } = missions.get({ mission_id: missionId });
        if (mission.state === "running") {
          const reason = `archived by ${by}`;
          const { isSelf, cancelAll } = await taskCanceller(reason, by);
          await cancelAll(missionId);
          const board = projection.board(missionId);
          const closedPanes = new Set<string>();
          for (const cards of Object.values(board.columns)) {
            for (const card of cards) {
              if (!card.pane_id || closedPanes.has(card.pane_id)) continue;
              closedPanes.add(card.pane_id);
              // R113m: a tab the owner attached is theirs: archiving never closes it (the mission's own windows close with the end push, D48)
              if (isAttachedTabPane(card.pane_id)) continue;
              const minion = card.minion;
              if (isSelf(minion)) {
                await ctx.localPanes?.close(card.pane_id, "mission_archived").catch(onError);
              } else {
                const requestId = `arch_${randomUUID().slice(0, 12)}`;
                await port.call("fleet.send", {
                  kind: "terminal.run",
                  to: minion!,
                  payload: {
                    request_id: requestId,
                    command: "close_app",
                    approved_by: by,
                    close_app: { mission_id: missionId, pane_id: card.pane_id, by },
                  },
                }).catch(onError);
              }
            }
          }
          await missions.transition({ mission_id: missionId, to: "failed", reason, by });
        } else {
          // R127: a mission that already ended may still have a task out (a turn that never came back, a queued one): archiving ends them for good
          const { cancelAll } = await taskCanceller(`archived by ${by}`, by);
          await cancelAll(missionId);
        }
        return (await missions.archive({ mission_id: missionId, by, reason: "archived by user" })) as never;
      } catch (err) {
        return webErr(err);
      }
    },
    /** R122: set an ended mission up again and plan it again for a new run (the owner approves the new plan once, in chat). */
    async rerunMission(missionId, actor) {
      try {
        const r = await startRerun(missionId, actor);
        planAndPost(missionId).catch(onError);
        return r as never;
      } catch (err) {
        return webErr(err);
      }
    },
    async updateMission(missionId, input, actor) {
      // D29: save the setup page's edits. A planned mission goes back to draft, so the planner runs again (as after create).
      // R122: saving the setup of an ended mission sets it up again first (the same mission, a new run).
      try {
        const cur = missions.get({ mission_id: missionId }).mission as { state?: string };
        if (cur.state === "done" || cur.state === "failed") await startRerun(missionId, actor);
        const updated = await missions.update({ mission_id: missionId, ...input, by: actor } as never);
        if ((updated as { mission?: { state?: string } }).mission?.state === "draft") {
          planAndPost(missionId).catch(onError);
        }
        return updated as never;
      } catch (err) {
        return webErr(err);
      }
    },
    async unarchiveMission(missionId, actor) {
      try {
        return (await missions.unarchive({ mission_id: missionId, by: actor || "overlord" })) as never;
      } catch (err) {
        return webErr(err);
      }
    },
    // R71: the real Delete (store drops the mission, the ledger keeps a mission_deleted marker)
    async deleteMission(missionId, actor) {
      try {
        return (await missions.delete({ mission_id: missionId, by: actor || "overlord" })) as never;
      } catch (err) {
        return webErr(err);
      }
    },
    async deleteArchivedMissions(actor) {
      try {
        return (await missions.deleteArchived({ by: actor || "overlord" })) as never;
      } catch (err) {
        return webErr(err);
      }
    },
    async cleanupMissions(input, actor) {
      try {
        const by = actor || "overlord";
        const keep = new Set(Array.isArray(input?.keep) ? input.keep : []);
        const active = missions.list({}).missions;
        const mission_ids: string[] = [];
        for (const m of active) {
          if (m.state === "running" || keep.has(m.mission_id)) continue;
          await missions.archive({ mission_id: m.mission_id, by, reason: "cleanup" });
          mission_ids.push(m.mission_id);
        }
        return { archived: mission_ids.length, count: mission_ids.length, mission_ids };
      } catch (err) {
        return webErr(err);
      }
    },
  };

  /**
   * R122: the owner said "run mission X again" in chat; the agent's tool put mission_rerun_requested on the ledger (its own, or a machine's
   * replicated one). Each request is answered once (mission_rerun_done goes on the ledger first, so a restart that replays it does not
   * set the mission up twice). The mission is found by id, else by name or objective (exactly, else when only one contains the words).
   */
  const handleRerunRequests = async (): Promise<void> => {
    const requests = rerunRequests;
    rerunRequests = [];
    for (const r of requests) {
      if (rerunHandled.has(r.request_id)) continue;
      rerunHandled.set(r.request_id, Date.now());
      await append([{ kind: "mission_rerun_done" as LedgerAppendEventInput["kind"], payload: { request_id: r.request_id }, sensitivity: "internal" }]).catch(onError);
      const say = async (mission_id: string | undefined, text: string): Promise<void> => {
        if (mission_id && ctx.stateDir) await postMissionChatLine(ctx.stateDir, mission_id, text).catch(onError);
      };
      const want = r.mission.trim().toLowerCase();
      const all = missions.list({}).missions as Array<{ mission_id: string; name?: string; objective?: string; text?: string; state: string }>;
      const label = (m: { name?: string; objective?: string; text?: string }): string => (m.name || m.objective || m.text || "this mission").slice(0, 80);
      const same = (v: string | undefined): boolean => !!v && v.trim().toLowerCase() === want;
      let hits = all.filter((m) => m.mission_id === r.mission.trim() || same(m.name));
      if (hits.length === 0) hits = all.filter((m) => same(m.objective) || same(m.text));
      if (hits.length === 0) hits = all.filter((m) => want.length >= 3 && [m.name, m.objective].some((v) => !!v && v.toLowerCase().includes(want)));
      if (hits.length > 1) {
        // an ended one wins when only one of them has ended; otherwise the owner is asked to name it
        const ended = hits.filter((m) => m.state === "done" || m.state === "failed");
        if (ended.length === 1) hits = ended;
      }
      if (hits.length !== 1) {
        await say(r.in_mission, hits.length === 0 ? `I could not find a mission called "${r.mission}" to run again.` : `More than one mission fits "${r.mission}", so I did not run any again. Tell me which one by its full name.`);
        continue;
      }
      const m = hits[0]!;
      if (m.state !== "done" && m.state !== "failed") {
        await say(m.mission_id, `I cannot run "${label(m)}" again: it is not finished (it is ${m.state === "blocked" ? "waiting" : m.state}). Only a finished or stopped mission can be run again.`);
        continue;
      }
      try {
        await startRerun(m.mission_id, "overlord");
        await say(m.mission_id, `Setting "${label(m)}" up again for a new run. I plan it with the skills learned last time and ask you to approve the plan once.`);
        planAndPost(m.mission_id).catch(onError);
      } catch (err) {
        onError(err);
        await say(m.mission_id, `I could not set "${label(m)}" up again: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  // R111: the leftovers finder, the clean-up service behind GET /mission/api/leftovers and POST .../clean, the agent bus
  // handlers, and the sweeper (on start and every 10 minutes): a done mission card whose window is gone clears by itself.
  // A mission is finished only when it is done, failed, archived or gone: planned, running, blocked and judging ones still use their windows.
  const unfinishedMissions = (): string[] => missions.list({}).missions.filter((m) => m.state !== "done" && m.state !== "failed").map((m) => m.mission_id);
  const selfNode = async (): Promise<string> => {
    const st = (await port.call("fleet.status", {}).catch(() => null)) as { node_id?: unknown } | null;
    if (typeof st?.node_id === "string" && st.node_id) return st.node_id;
    const hello = (await port.hello().catch(() => undefined)) as { node_id?: unknown } | undefined;
    return typeof hello?.node_id === "string" ? hello.node_id : "";
  };
  // The other machines answer for themselves over the fleet channel the pane actions already use (mission/src/cleanup/remote.ts).
  const remote = createCleanupRemote({
    send: (node, payload) => port.call("fleet.send", { kind: "terminal.run", to: node, payload }),
    unfinished: unfinishedMissions,
    ...(ctx.cleanupTimeoutMs ? { timeoutMs: ctx.cleanupTimeoutMs } : {}),
    machines: async () => {
      const me = await selfNode();
      const online = onlineMinions(await port.call("fleet.status", {})).filter((m) => m.node_id !== me);
      const label = (m: { node_id: string; name?: string }, dup: boolean): string => `${(m.name || m.node_id).replace(/:/g, "-")}${dup ? ` (${m.node_id})` : ""}`;
      return online.map((m) => ({ node: m.node_id, label: label(m, online.filter((o) => (o.name || o.node_id) === (m.name || m.node_id)).length > 1) }));
    },
  });
  // wire_ui_overlord.ts owns the terminal.out subscription and hands the minions' clean-up answers over (cleanup_hook.ts).
  const unsubCleanupOut = setCleanupOut((payload, from) => remote.onOut(payload, from));
  const cleanup = bindCleanup(
    ctx,
    {
      missionRunning: (id) => (id ? unfinishedMissions().includes(id) : unfinishedMissions().length > 0),
      missionName: (id) => (missions.list({ includeArchived: true }).missions.find((m) => m.mission_id === id) as { name?: string } | undefined)?.name,
      // A card's window is judged on the machine it belongs to: this machine's own list for a card of the main machine, the
      // minion's own list for a minion's card (a minion that does not answer, or a card with no machine, is never judged).
      cards: async () => {
        const refs = projection.paneRefs();
        const open = new Set(unfinishedMissions());
        const me = refs.some((r) => !open.has(r.mission_id)) ? await selfNode() : "";
        const lives = new Map<string, Promise<Set<string> | null>>();
        return Promise.all(
          refs.map(async (r) => {
            const base = { task_id: r.task_id, mission_id: r.mission_id, pane_id: r.pane_id };
            if (open.has(r.mission_id)) return base; // still in use: never judged (the finder ignores a card of an unfinished mission)
            if (!r.minion) return { ...base, pane_live: null };
            if (me && r.minion === me) return base;
            if (!lives.has(r.minion)) lives.set(r.minion, remote.livePanes(r.minion));
            const live = await lives.get(r.minion)!;
            return { ...base, pane_live: live ? live.has(r.pane_id) : null };
          }),
        );
      },
      liveOf: async (node) => {
        if (!node || node === "overlord" || node === (await selfNode())) return undefined;
        return remote.livePanes(node);
      },
      remotes: () => remote.remotes(),
      clearCardPane: (task_id) => {
        if (!projection.clearPaneRef(task_id)) return;
        if (!clearedFile) return;
        atomicWriteJsonSync(clearedFile, projection.clearedPaneRefs());
      },
    },
    onError,
  );
  web.cleanup = cleanup.service;

  const runJudge = (mission_id: string) => {
    const runTurn = ctx.runTurn;
    if (!runTurn) return;
    judgeMission(
      {
        missions: missions as never,
        findings: (id) => consumer.findings(id) as never,
        runTurn,
        append,
        notifications,
        onEvent: (ev) => void judge.book.apply(ev),
      },
      mission_id,
    ).catch(onError);
  };

  // R112f: per-mission step results, judge outcome and ended-mission deduplication for the single end report.
  const reportedMissions = new Set<string>(); // msg_ids of the reports already in the ledger or posted: `report:<mission>` (run 1), `report:<mission>:<run>`
  const reportIdOf = (mission_id: string, run: number): string => (run > 1 ? `report:${mission_id}:${run}` : `report:${mission_id}`);
  const lastReports = new Map<string, MissionReport>(); // R122: the latest report of each mission, for the next run's "what improved" line (M10: only for held missions)
  /** M10: the latest report of a mission that left memory, read from the ledger (same as lastReports would have said). */
  const loadLastReport = async (mission_id: string): Promise<MissionReport | undefined> => {
    try {
      let found: MissionReport | undefined;
      for (const ev of (await scanMission(mission_id)).kanban) {
        const p = (ev.payload ?? {}) as Record<string, unknown>;
        if (ev.kind === "mission_msg" && typeof p.msg_id === "string" && p.msg_id.startsWith("report:") && p.report && typeof p.report === "object") found = p.report as MissionReport;
      }
      return found;
    } catch (err) {
      onError(err);
      return undefined;
    }
  };
  /**
   * v1.2.0 M10 (R206): drop what the ledger replay filled for missions that left memory: the per-mission sets and maps of this file. Run only after
   * the ledger has been read and its candidates handled (gapsRaised / reportedMissions / rerunHandled are read after the whole replay, not during).
   */
  const trimMissionSets = (): void => {
    const held = new Set([...chat.held(), ...projection.heldMissions()]);
    for (const t of [...gapsRaised]) {
      const m = taskStore.get(t)?.mission_id;
      if (!m || !held.has(m)) gapsRaised.delete(t);
    }
    for (const id of [...reportedMissions]) if (!held.has(reportMissionOf(id))) reportedMissions.delete(id);
    for (const m of [...lastReports.keys()]) if (!held.has(m)) lastReports.delete(m);
    for (const k of [...stepResultsByMission.keys()]) if (!held.has(k.slice(0, k.lastIndexOf("#")))) stepResultsByMission.delete(k);
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    for (const [id, at] of [...rerunHandled]) if (at < dayAgo) rerunHandled.delete(id);
  };
  let lastMemTrim = 0;
  const stepResultsByMission = new Map<string, Map<string, StepResult[]>>(); // keyed `<mission>#<run>`
  const recordStepResults = (missionId: string, taskId: string, stepResults: StepResult[], persist: boolean): void => {
    if (!missionId || !taskId || stepResults.length === 0) return;
    const key = `${missionId}#${taskRun.get(taskId) ?? runNow(missionId)}`;
    let byTask = stepResultsByMission.get(key);
    if (!byTask) stepResultsByMission.set(key, (byTask = new Map()));
    byTask.set(taskId, stepResults);
    // R158: a task's end that is not a ledger replay (persist): its steps the planner journal has not heard of yet
    if (persist) journalStepResults(missionId, taskId, stepResults);
    if (persist) {
      void append([
        {
          kind: "mission_step_results" as LedgerAppendEventInput["kind"],
          payload: { mission_id: missionId, task_id: taskId, step_results: stepResults },
          sensitivity: "internal",
        },
      ]).catch(onError);
    }
  };
  onLocalStepResults = (mid, tid, sr) => recordStepResults(mid, tid, sr, true);
  const lastOutcomeByMission = new Map<string, { met: boolean; verdict: string }>();
  let endedCandidates: Array<{ mission_id: string; state: "done" | "failed" | "stopped"; run: number; reason?: string; at?: string }> = [];
  // R122: "run mission X again" asked by an agent (its tool puts mission_rerun_requested on the ledger); each request is answered once (mission_rerun_done)
  let rerunRequests: Array<{ request_id: string; mission: string; in_mission?: string }> = [];
  const rerunHandled = new Map<string, number>(); // request_id -> when it was handled (ms); an answer older than a day is forgotten (M10)

  const applyEvent = async (ev: MissionLedgerEvent) => {
    {
      const q = (ev.payload ?? {}) as Record<string, unknown>;
      if (ev.kind === "task_blocked" && typeof q.task_id === "string") {
        const n = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
        blockInfo.set(q.task_id, {
          reason: typeof q.block_reason === "string" ? q.block_reason : "blocked",
          ...(typeof q.detail === "string" && q.detail.trim() ? { detail: q.detail.trim() } : {}),
          ...(n(q.step) !== undefined ? { step: n(q.step)! } : {}),
          ...(n(q.steps) !== undefined ? { steps: n(q.steps)! } : {}),
          ...(ev.node_id ? { node: ev.node_id } : {}),
        });
      }
      if (ev.kind === "task_progress" && typeof q.task_id === "string" && isOwnerQuestion(q.text)) {
        // R155: a step waits for the owner's Retry / Skip / Stop: the mission is blocked on it (findings/consume.ts); the block names the step
        const at = /\bstep (\d+) of (\d+)/.exec(String(q.text));
        blockInfo.set(q.task_id, { reason: "owner_question", ...(at ? { step: Number(at[1]), steps: Number(at[2]) } : {}), ...(ev.node_id ? { node: ev.node_id } : {}) });
      }
      if (ev.kind === "task_assigned" && typeof q.body === "string" && q.body.includes("resume_of")) {
        // R87: a Continue's task takes over from the blocked one (also when the ledger is replayed after a restart)
        try {
          const of = (JSON.parse(q.body) as { resume_of?: unknown }).resume_of;
          if (typeof of === "string" && of) markTakenOver(of);
        } catch {
          /* not a JSON body */
        }
      }
    }
    {
      const q = (ev.payload ?? {}) as Record<string, unknown>;
      const mid = typeof q.mission_id === "string" ? q.mission_id : "";
      // R122: an ended mission set up again starts its next run
      if (ev.kind === "mission_state_change" && mid && q.to === "draft" && (q.from === "done" || q.from === "failed")) {
        const pre = preCounted.get(mid) ?? 0;
        if (pre > 0) preCounted.set(mid, pre - 1);
        else runsOf.set(mid, runNow(mid) + 1);
      }
      if ((ev.kind === "task_assigned" || ev.kind === "task_created") && mid && typeof q.task_id === "string" && !taskRun.has(q.task_id)) taskRun.set(q.task_id, runNow(mid));
      if (ev.kind === "mission_rerun_requested" && typeof q.request_id === "string" && typeof q.mission === "string") {
        rerunRequests.push({ request_id: q.request_id, mission: q.mission, ...(typeof q.in_mission === "string" ? { in_mission: q.in_mission } : {}) });
      }
      if (ev.kind === "mission_rerun_done" && typeof q.request_id === "string") rerunHandled.set(q.request_id, Date.now());
    }
    const res = consumer.apply(ev as never);
    if (res.mission_id && res.changes?.length) {
      // The consumer moved the mission in the store from a task event; put each move on the ledger (idempotent).
      await missions.ledgerStateChanges(res.mission_id, res.changes, ev.event_id, `${ev.kind} moved the mission`).catch(onError);
    }
    projection.apply(ev);
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (typeof p.task_id === "string") eventTask.set(ev.event_id, p.task_id);
    if (
      (ev.kind === "mission_step_results" || ev.kind === "task_result" || ev.kind === "task_blocked") &&
      typeof p.task_id === "string" &&
      Array.isArray(p.step_results)
    ) {
      const mid = typeof p.mission_id === "string" ? p.mission_id : taskStore.get(p.task_id)?.mission_id;
      if (mid) recordStepResults(mid, p.task_id, p.step_results as StepResult[], false);
    }
    if (ev.kind === "mission_msg" && typeof p.msg_id === "string" && p.msg_id.startsWith("report:") && typeof p.mission_id === "string") {
      reportedMissions.add(p.msg_id);
      if (p.report && typeof p.report === "object") lastReports.set(p.mission_id, p.report as MissionReport);
    }
    if (ev.kind === "mission_goal_confirmed" && typeof p.mission_id === "string") {
      const met = p.outcome === "done";
      const verdict = met ? (p.by === "overlord" ? "Objective met." : "Objective met (confirmed by the owner).") : "Objective not met.";
      lastOutcomeByMission.set(p.mission_id, { met, verdict });
    }
    if (ev.imported !== 1) {
      if (ev.kind === "mission_capability_gap" && typeof p.task_id === "string") {
        gapsRaised.add(p.task_id);
        if (typeof p.minion === "string" && typeof p.mission_id === "string") openGaps.set(p.minion, { mission_id: p.mission_id, task_id: p.task_id });
      }
      if (ev.kind === "task_blocked" && p.block_reason === "capability_gap" && typeof p.task_id === "string") {
        const t = taskStore.get(p.task_id);
        const mission_id = typeof p.mission_id === "string" ? p.mission_id : t?.mission_id;
        if (mission_id) {
          const run = taskStore.runs(p.task_id).find((r) => r.run_id === p.run_id);
          const card = Object.values(projection.board(mission_id).columns).flat().find((c) => c.task_id === p.task_id);
          const minion =
            run?.claimed_by ?? (t?.assignee.startsWith("minion:") ? t.assignee.slice("minion:".length) : undefined) ?? card?.minion ?? undefined;
          gapCandidates.push({
            task_id: p.task_id,
            mission_id,
            need: typeof p.detail === "string" ? p.detail : "",
            ...(typeof p.run_id === "string" ? { run_id: p.run_id } : {}),
            ...(minion ? { minion } : {}),
          });
        }
      }
      if (ev.kind === "change_decided" && typeof p.proposal_id === "string") {
        // Not awaited: the rollout waits for the minions' reports (up to 60 s) before it re-issues the task.
        void rollout
          .onChangeDecided({
            proposal_id: p.proposal_id,
            tier: typeof p.tier === "string" ? p.tier : "T1",
            decision: p.decision === "approved" ? "approved" : "rejected",
            decided_by: typeof p.decided_by === "string" ? p.decided_by : "owner",
            ...(typeof p.mission_id === "string" ? { mission_id: p.mission_id } : {}),
            ...(typeof p.task_id === "string" ? { task_id: p.task_id } : {}),
            ...(typeof p.note === "string" ? { note: p.note } : {}),
            ...(typeof p.version === "number" ? { version: p.version } : {}),
          })
          .catch(onError);
      }
    }
    if (ev.kind === "notification" && typeof p.id === "string" && !memRows.get(p.id)) {
      // restart: the row was written before; replay it (and its card's open action) without a new event
      await memRows.put(p as never);
      const task_id = typeof p.event_id === "string" ? eventTask.get(p.event_id) : undefined;
      if (task_id && p.state === "open") projection.setOpenAction(task_id, `alert:${p.id}`, `ev:${p.event_id}`);
    }
    await chat.apply(ev as never);
    // D48: the mission ended (done, failed, archived): every machine that ran its tasks closes the mission's panes.
    const ended = ev.imported !== 1 ? endedMissionOf(ev) : undefined;
    if (ended) {
      void unwireTrust.missionEnded(ended).catch(onError);
      const reason = typeof p.reason === "string" ? p.reason : undefined;
      const state: "done" | "failed" | "stopped" =
        ev.kind === "mission_archived" || (reason && (/\b(archiv|stop|cancel)\b/i.test(reason) || /^stopped by /i.test(reason)))
          ? "stopped"
          : p.to === "done"
            ? "done"
            : "failed";
      endedCandidates.push({ mission_id: ended, state, run: runNow(ended), ...(reason ? { reason } : {}), ...(ev.ts ? { at: ev.ts } : {}) });
    }
    if ((JUDGE_EVENT_KINDS as readonly string[]).includes(ev.kind)) {
      judge.book.apply({ kind: ev.kind, event_id: ev.event_id, seq: ev.seq, payload: (ev.payload ?? {}) as Record<string, unknown> });
    }
    const toJudging = res.mission_id && res.changes?.some((c) => c.to === "judging");
    if (toJudging) runJudge(res.mission_id!);
  };

  // Two cursors: the overlord's own ledger by seq, and the minions' replicated ledgers (pane_opened,
  // pane_action, mission_finding are only recorded there) by import_seq, since each minion has its own seq.
  let cursor = 0;
  let importCursor = 0;
  let polling: Promise<void> | null = null;
  const pollOnce = async () => {
    if (!primed) refreshOpen();
    for (;;) {
      const batch = await port.ledgerRead(cursor + 1, READ_BATCH);
      for (const ev of batch) {
        cursor = Math.max(cursor, ev.seq);
        noteHot(ev.kind);
        unwireTail.feed(ev as never);
        await applyEvent(ev);
      }
      if (!primed) (chat.trim(), projection.trim()); // M10: the replay never holds every ended mission at once
      if (batch.length < READ_BATCH) break;
    }
    // After the batch (a replay has seen the mission_capability_gap that followed an old block): one gap per task.
    const found = gapCandidates;
    gapCandidates = [];
    for (const c of found) {
      if (gapsRaised.has(c.task_id)) continue;
      gapsRaised.add(c.task_id);
      if (c.minion) openGaps.set(c.minion, { mission_id: c.mission_id, task_id: c.task_id });
      await gap.onTaskBlocked(c).catch(onError);
    }
    // R112f: post one plain report in Agent Chat and keep it on the mission's board card after the batch (so replay sees existing report:* msgs first).
    const endedBatch = endedCandidates;
    endedCandidates = [];
    for (const c of endedBatch) {
      const msgId = reportIdOf(c.mission_id, c.run);
      if (reportedMissions.has(msgId)) continue;
      reportedMissions.add(msgId);
      let objective = "";
      try {
        const m = missions.get({ mission_id: c.mission_id }).mission;
        objective = m.objective ?? m.text ?? "";
      } catch {
        /* mission may not exist in store */
      }
      const stepResults = [...(stepResultsByMission.get(`${c.mission_id}#${c.run}`)?.values() ?? [])].flat();
      const fallbackSteps =
        stepResults.length === 0
          ? taskStore.list({ mission_id: c.mission_id }).filter((t) => (taskRun.get(t.task_id) ?? 1) === c.run).map((t) => ({ title: t.title, state: t.state }))
          : [];
      const previous = c.run > 1 ? (lastReports.get(c.mission_id) ?? (await loadLastReport(c.mission_id))) : undefined;
      const outcome =
        c.state === "done"
          ? (lastOutcomeByMission.get(c.mission_id) ?? { met: true, verdict: "Objective met." })
          : c.state === "stopped"
            ? { met: false, verdict: c.reason ? `Stopped (${c.reason}).` : "Stopped by owner." }
            : { met: false, verdict: c.reason ? `Objective not met: ${c.reason}` : "Objective not met." };
      const report = buildMissionReport({
        mission_id: c.mission_id,
        state: c.state,
        objective,
        met: outcome.met,
        verdict: outcome.verdict,
        stepResults,
        fallbackSteps,
        ...(c.run > 1 ? { run: c.run } : {}),
        ...(previous ? { previous } : {}),
        ...(c.at ? { at: c.at } : {}),
      });
      const payload = { mission_id: c.mission_id, msg_id: msgId, from: "overlord", text: report.text, report, at: report.at };
      try {
        const [r] = await append([{ kind: "mission_msg", payload, sensitivity: "internal" }]);
        const ev = { event_id: r?.event_id ?? `report-${msgId}`, seq: r?.seq ?? cursor + 1, kind: "mission_msg", ts: report.at, payload };
        lastReports.set(c.mission_id, report);
        await chat.apply(ev as never);
        projection.apply(ev as never);
        chat.touch(c.mission_id); // M10: a report posted now keeps its mission in memory for the day, whatever time the ledger stamped on it
        projection.touch(c.mission_id);
      } catch (err) {
        onError(err);
      }
    }
    if (port.ledgerReadImported) {
      for (;;) {
        const batch = await port.ledgerReadImported(importCursor + 1, READ_BATCH);
        for (const ev of batch) {
          importCursor = Math.max(importCursor, ev.import_seq ?? 0);
          noteHot(ev.kind);
          unwireTail.feed(ev as never);
          if (!skipImported(ev.kind)) await applyEvent(ev);
        }
        if (!primed) (chat.trim(), projection.trim());
        if (batch.length < READ_BATCH) break;
      }
    }
    await handleRerunRequests();
    // v1.2.0 M10 (R206): after the first replay and then every ten minutes, only open missions and ended ones touched in the last day stay in memory
    if (!primed || Date.now() - lastMemTrim >= 10 * 60 * 1000) {
      lastMemTrim = Date.now();
      refreshOpen();
      chat.trim();
      projection.trim();
      trimMissionSets();
    }
    primed = true;
  };
  // D45/D48: a mission left in judging with every goal met (or no goals) ends done. Runs once, after the first read of the
  // ledger has filled the judgement book; later judgements end themselves in judgeMission.
  let stuckSwept = false;
  const sweepStuckJudging = async () => {
    if (stuckSwept) return;
    stuckSwept = true;
    for (const m of missions.list({}).missions) {
      if (m.state === "judging") await judge.finishByItself(m.mission_id).catch(onError);
    }
  };
  // R111: the sweep on start runs before the first read of the ledger, when no card is known yet; run it once more right after.
  let cleanedAfterFirstRead = false;
  const sweepLeftoversOnce = async () => {
    if (cleanedAfterFirstRead) return;
    cleanedAfterFirstRead = true;
    await cleanup.local.sweep().catch(onError);
  };
  const poll = (): Promise<void> => {
    polling ??= pollOnce()
      .then(sweepStuckJudging)
      .then(sweepLeftoversOnce)
      .catch(onError)
      .finally(() => {
        polling = null;
      });
    return polling;
  };

  // Heartbeats and task activity per minion node (E18-S02 hello; any task.* from it counts too).
  const lastSeen: Record<string, number> = {};
  const unsub = port.subscribe(["hello", "task.claim", "task.progress", "task.result", "task.blocked"], (d) => {
    const from = d.from || d.envelope.sender || "";
    if (!from) return;
    lastSeen[from] = Date.now();
    projection.noteHeartbeat(`minion:${from}`);
    if (d.envelope.kind === "task.progress") rollout.onMinionReport(from);
    // R112f: fleet/src/dispatch/consume.ts strips extra fields when writing task_result / task_blocked to the
    // overlord ledger, so capture step_results directly from the delivered fleet envelope and persist them.
    // R158: a remote minion's step ended (its chat line carries step_try): the planner journal records it
    if (d.envelope.kind === "task.progress") {
      const p = d.envelope.payload as Record<string, unknown> | undefined;
      if (p?.["step_try"]) recordStepTry(p);
      // R180: a step on another machine names the pane its agent acts in: the mission's canvas here follows it
      const use = paneUseOfProgress(from, p);
      if (use) emitPaneUse(use);
    }
    if (d.envelope.kind === "task.result" || d.envelope.kind === "task.blocked") {
      const p = d.envelope.payload as Record<string, unknown> | undefined;
      if (p && typeof p.task_id === "string" && Array.isArray(p.step_results)) {
        const mid = typeof p.mission_id === "string" ? p.mission_id : taskStore.get(p.task_id)?.mission_id;
        if (mid) recordStepResults(mid, p.task_id, p.step_results as StepResult[], true);
      }
    }
  });
  const offlineBlocked = new Set<string>();
  /** R157: a task that only closes what the mission opened on a machine (fan-out's clean-up task; not a work task that ends with a clean-up step). */
  const cleanupOnly = (body: string): boolean => {
    try {
      return (JSON.parse(body) as { cleanup?: unknown } | null)?.cleanup === true;
    } catch {
      return false;
    }
  };
  const degradedTick = async () => {
    try {
      const running = taskStore.list({ state: "running" }).filter((t) => t.mission_id);
      // R157: this machine runs its own steps and sends no heartbeat to itself: it is never offline while it runs
      const self = await getSelfId();
      if (self) lastSeen[self] = Date.now();
      // R157: only the machines a mission's steps use can block it (a clean-up task waits on machines the plan never uses)
      const used: Record<string, string[]> = {};
      for (const mid of new Set(running.map((t) => t.mission_id!))) {
        const nodes = new Set<string>();
        for (const t of taskStore.list({ mission_id: mid })) {
          if (cleanupOnly(t.body)) continue;
          if (t.assignee) nodes.add(t.assignee.startsWith("minion:") ? t.assignee.slice("minion:".length) : t.assignee);
          const claimed = taskStore.runs(t.task_id).at(-1)?.claimed_by;
          if (claimed) nodes.add(claimed);
        }
        used[mid] = [...nodes];
      }
      const ms: Record<string, { state: never; reason?: string }> = {};
      for (const m of missions.list({}).missions) {
        ms[m.mission_id] = { state: m.state as never, ...(offlineBlocked.has(m.mission_id) ? { reason: REASON_OFFLINE } : {}) };
      }
      const out = degraded({
        tasks: running.map((t) => ({ task_id: t.task_id, mission_id: t.mission_id!, state: t.state, minion: t.assignee })),
        lastSeen,
        missions: ms,
        used,
        now: Date.now(),
      });
      for (const mv of out.missions) {
        await missions.transition({ mission_id: mv.mission_id, to: mv.to, reason: mv.reason, by: "overlord" });
        if (mv.to === "blocked") offlineBlocked.add(mv.mission_id);
        else offlineBlocked.delete(mv.mission_id);
      }
    } catch (err) {
      onError(err);
    }
  };

  // spec 011 wiring point (no-op until T151).
  stepTabs.guard(web);
  const unwireTrust = wireTrustOverlord({ port, append, router: web, missions, tasks, chat, config: loadTrustConfig(ctx.configDir), onError,
    ...(ctx.configDir ? { skillsDirs: [path.join(ctx.configDir, "skills")] } : {}),
    memory: changes.memory as never,
    ...(ctx.runTurn ? { runTurn: (prompt: string) => ctx.runTurn!({ mission_id: "trust", prompt, attempt: 1 }).then((r) => r.text) } : {}),
  });
  trustModes = unwireTrust.modes;
  void unwireTrust.sweepEnded().catch(onError); // D48: panes left by missions that ended before this start close too
  const unwireTail = wireTailOverlord({ port, append, router: web, ledger: port, fleetStatus: () => port.call("fleet.status", {}),
    config: loadTailConfig(ctx.configDir), onError, ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}) }); // spec 013 T182
  const unwireUi = wireUiOverlord({ ...(ctx.abilitiesTimeoutMs ? { skillsTimeoutMs: ctx.abilitiesTimeoutMs } : {}), port, append, ...(ctx.core?.endpoint ? { coreEndpoint: ctx.core.endpoint } : {}), router: web, ledger: port, fleetStatus: () => port.call("fleet.status", {}),
    ...(ctx.runTurn ? { runTurn: ctx.runTurn } : {}), ...(ctx.assistControl ? { control: ctx.assistControl } : {}), config: loadTailConfig(ctx.configDir), onError,
    ...(ctx.configDir ? { configDir: ctx.configDir } : {}), ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}),
    ...(ctx.localPanes ? { localPanes: ctx.localPanes } : {}), ...(ctx.localDesktop ? { localDesktop: ctx.localDesktop } : {}), ...(ctx.browserTabs ? { browserTabs: ctx.browserTabs } : {}), ...(ctx.chatApprovals ? { approvals: ctx.chatApprovals } : {}),
    missionFeed: (id) => (void chat.ensure(id).catch(onError), chat.list(id)) }); // spec 015 T211; R165: the mission's lines in Agent Chat
  uiAskSkills = unwireUi.askSkills;
  const unwireNotify = wireNotify({ port, config: loadNotifyConfig(ctx.configDir), onError });
  const unwireVoice = wireVoiceOverlord({ onError }); // R77: /mission/api/voice/{status,assets}; the socket upgrades in panes.ts

  // A machine's task of a mission runs, or a mission is blocked for an offline machine: the offline pass and the fast poll are needed.
  const missionRuns = (): boolean => offlineBlocked.size > 0 || taskStore.list({ state: "running" }).some((t) => t.mission_id);
  pollLoop = () => {
    pollTimer = null;
    void (async () => {
      try {
        await poll();
        if (missionRuns()) await degradedTick();
      } catch (err) {
        onError(err);
      }
      schedulePoll(missionRuns() || Date.now() < hotUntil ? fastMs : idleMs);
    })();
  };
  schedulePoll(fastMs);

  return {
    role: "overlord",
    handlers: local ? local.handlers : {},
    ...(local ? { runner: local.runner, hook: local.hook } : {}),
    consumer,
    kanban,
    chat,
    judge,
    web,
    busHandlers: cleanupBusHandlers(cleanup.service),
    cleanup,
    async http(req, res) {
      if (await handlePlannerHttp(plannerJournal, req, res)) return true; // R158: the planner's lessons, seen and edited by the owner
      if (await nodeMemoryHttp().handle(req, res)) return true; // v1.1.0 C9: the Memory page's GET rows (read-only; owner edits go through chat)
      if (await ops.http(req, res)) return true;
      if (await unwireTail.http(req, res)) return true;
      if (await unwireVoice.http(req, res)) return true;
      if (await unwireUi.http(req, res)) return true;
      const km = /^\/mission\/api\/([^/?]+)\/kanban(?:\?|$)/.exec(req.url ?? "");
      if (km) await projection.ensure(decodeURIComponent(km[1]!)).catch(onError); // M10: a mission that left memory is read from the ledger first
      if (kanban.handle(req, res)) return true;
      if (await handleChatHttp(chat, req, res)) return true;
      return handleJudgeHttp(judge, req, res);
    },
    poll,
    held: () => ({ chat: chat.held(), kanban: projection.heldMissions() }),
    degradedTick,
    async close() {
      cleanup.stop();
      unsubCleanupOut();
      remote.dispose();
      local?.stop();
      pollClosed = true;
      if (pollTimer) clearTimeout(pollTimer);
      unsub();
      await polling;
      await changes();
      await unwireTrust();
      await unwireTail();
      await unwireUi();
      await unwireNotify();
      await unwireVoice();
      kanban.close();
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
  /** The browser extension routes (/mission/api/browser/*, card t_67ea0d28); they answer first and need no mission service. */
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
