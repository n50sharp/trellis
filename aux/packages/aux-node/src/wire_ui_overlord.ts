// Overlord wiring of the spec 015 UI flow (tasks.md 'HTTP shapes'): welcome, flow, assist, team and terminal
// services. Reached from missions.ts startMissions next to wireTailOverlord; missions.ts chains http() into its own.
// Each service is built on its own: one that throws at start is reported through onError and the others stay mounted.
import { atomicWriteJsonSync } from "@trellis/aux-sdk";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import os from "node:os";
import path from "node:path";
import { createAssist, findMachine, handleAssist, type ApprovalNoticeIn, type AssistWork, type ChatApprovals, type WorkDone } from "../../mission/src/assist/index.ts";
import { createHelperAsks } from "../../mission/src/assist/api.ts";
import { friendlyMachineName } from "../../mission/src/assist/machines.ts";
import { isCleanupStep } from "../../mission/src/plan/cleanup.ts";
import { clearChatActionHost, setChatActionHost, type ChatActionHost, type ChatActionMission } from "../../mission/src/assist/chat_actions.ts";
import { getRegisteredBrowserStatus, type ExtStatusSummary } from "../../mission/src/browserext/index.ts";
import { withPlainRule } from "../../mission/src/chat/plain_reply.ts";
import type { MissionFeedLine, MissionLineNames } from "../../mission/src/assist/mission_lines.ts";
import { createExploreChat } from "../../mission/src/assist/explore_chat.ts";
import { createStepFeed, chatKey } from "../../mission/src/assist/steps.ts";
import { exploreSkillText, nodeExploreSession, nodeSourceHost } from "./wire_learn.ts";
import { asksSource, createNodeSourceChat } from "./wire_source_chat.ts";
import { applyNamePrefix } from "../../agent-runtime/src/default_rules.ts";
import { ChatWork, fileWorkStore, type QuickPort, type QuickSettings, type WorkJob, type WorkStore } from "../../mission/src/chat/work.ts";
import { createFastDecider, createFastSettingsReader, FAST_SETTINGS_FILE, FAST_TODAY_FILE, readFastToday } from "../../agent-runtime/src/fast.ts";
import { handleFast, type FastSettingsView } from "../../mission/src/fast/api.ts";
import { makeCoreFetch } from "../../agent-runtime/src/fetch.ts";
import { createCanvasState, dedupePanesById, handleCanvasState, type CanvasPaneRow, type CanvasState } from "../../mission/src/canvasstate/index.ts";
import { onPaneCanvas, onPaneUse } from "./pane_canvas.ts";
import { NO_MISSION_ID as NO_MISSION_CANVAS_ID } from "../../mission/src/openapp/service.ts";
import { createOpenApp, createOpenAppMinion, createPermitStore, handleOpenApp, validateAppUrl, type MinionAnswer } from "../../mission/src/openapp/index.ts";
import type { OpenAppPanes } from "../../mission/src/openapp/minion.ts";
import { nodeContextMeter, type ContextMeterPort } from "../../mission/src/web/context_meter.ts";
import { createTeam, handleTeam } from "../../mission/src/team/index.ts";
import { createTerminalService, createToolFeed, handleTerminal, observeMissionSessions, type TerminalState } from "../../mission/src/terminal/index.ts";
import { createFlow, createIsolationController, createWelcome, handleWelcome } from "../../mission/src/welcome/index.ts";
import type { RunTurnFn } from "../../mission/src/plan/index.ts";
import { createSkillsRemote } from "../../mission/src/plan/skills_remote.ts";
import { createSkillSync, nodeSkillShare, nodeSkillSync, setNodeSkillShare, setNodeSkillSync, type SkillSync } from "../../mission/src/plan/skills_sync.ts";
import { createNodeSkillShare, skillShareEnabled } from "./wire_changes_minion.ts";
import type { AskSkills } from "../../mission/src/plan/abilities.ts";
import type { FleetCorePort, FleetDelivery } from "./fleet.ts";
import type { OwnerTurns } from "../../pane/src/index.ts";
import type { Disposer } from "./wire_trust_minion.ts";
import { createAgentTurnRemote, createAgentTurnRouter, type AgentTurnReq } from "./agent_chat_route.ts";
import type { AssistTurnOptions, ChatMachine } from "../../mission/src/assist/assist.ts";
import { matchExplore, splitCanvasHint } from "../../mission/src/assist/explore_chat.ts";
import { EXPLORE_MAX_MS } from "../../mission/src/learn/explore.ts";
import { cleanupOutHook, setCleanupStore } from "./cleanup_hook.ts";
import { createPaneRouter, paneOpCarrier, type PaneOpPanes, type PaneOpResult } from "./pane_route.ts";
import { createModelsCatalog, egressModelsGet, type ModelsGet } from "./models_catalog.ts";
import { ASSIST_PROFILE, WORKER_PROFILE, ensureOverlordAgentProfiles } from "./agent_profiles.ts";
import { createRestartHttpHandler } from "./restart.ts";
import { createCandidateSource, createFastRoute, createRouteFast, FAST_SHADOW_FILE, readShadowCounts } from "./fast_route.ts";
import { observeChatEvents, observeSessionEvents } from "./wire_turns.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import { resolveAuxStateDir } from "./memory.ts";

// The node's side of the chat agent's take_work tool (tools/src/fleet_work.ts; docs/v1.3.0/k62-overlord-vs-minion.md 5.2).
export const TAKE_WORK_BUS_METHOD = "fleet.take_work";
/** How long one bus request waits for the machine before it answers {done:false}; a tool's bus request gives up after 20 s. */
const TAKE_WORK_SLICE_MS = 12_000;
/** How long a finished hand-off's answer is kept for an agent that has not asked again (its turn was stopped). */
const TAKE_WORK_KEEP_MS = 10 * 60_000;

interface TakeWorkAnswer {
  ok: boolean;
  text: string;
}
type TakeWorkHost = (session_id: string, ask: { machine: string; instruction: string; steps?: string[] }) => Promise<TakeWorkAnswer>;
/** Set by the running wireUiOverlord that can make mission tasks; a minion's node never has one. */
let takeWorkHost: TakeWorkHost | null = null;

// The mission machine of each helper session, as its last turn said it. Kept after the turn: a queued steer runs on in the same chat.
const chatMachines = new Map<string, ChatMachine>();

export function noteChatMachine(session_id: string, machine: ChatMachine | undefined): void {
  if (machine) chatMachines.set(session_id, machine);
  else chatMachines.delete(session_id);
}

/**
 * Agent bus methods for take_work (same wire as execApprovalBusHandlers): wire_services.ts serves them. With
 * `chat_machine` it answers the session's mission machine, which the agent's pane tools ask before they act (agent-runtime pane-host.ts).
 */
export function fleetWorkBusHandlers(o: { sliceMs?: number } = {}): Record<string, (agent: string, params: unknown) => Promise<unknown>> {
  const jobs = new Map<string, { session_id: string; answer: Promise<TakeWorkAnswer> }>();
  const refused = (text: string) => ({ done: true, ok: false, text });
  return {
    [TAKE_WORK_BUS_METHOD]: async (agent, params) => {
      if (agent !== ASSIST_PROFILE) return refused("Only the Overlord chat can hand work to another machine.");
      const p = (params ?? {}) as { session_id?: unknown; chat_machine?: unknown; job?: unknown; machine?: unknown; instruction?: unknown; steps?: unknown };
      const session_id = typeof p.session_id === "string" ? p.session_id : "";
      if (p.chat_machine === true) return { machine: chatMachines.get(session_id) ?? null };
      let id = typeof p.job === "string" ? p.job : "";
      if (id) {
        if (jobs.get(id)?.session_id !== session_id) return refused("I lost track of that hand-off. If the machine answers, its answer appears in this chat.");
      } else {
        if (!takeWorkHost) return refused("This machine cannot hand work to other machines right now.");
        const machine = typeof p.machine === "string" ? p.machine.trim() : "";
        const instruction = typeof p.instruction === "string" ? p.instruction.trim() : "";
        if (!machine || !instruction) return refused("Say which machine, and what it should do.");
        const steps = Array.isArray(p.steps) ? p.steps.filter((s): s is string => typeof s === "string" && s.trim() !== "") : [];
        id = randomUUID();
        const answer = takeWorkHost(session_id, { machine, instruction, ...(steps.length ? { steps } : {}) });
        jobs.set(id, { session_id, answer });
        const key = id;
        void answer.then(() => void setTimeout(() => jobs.delete(key), TAKE_WORK_KEEP_MS).unref());
      }
      let timer: NodeJS.Timeout | undefined;
      const answer = await Promise.race([
        jobs.get(id)!.answer,
        new Promise<null>((resolve) => {
          timer = setTimeout(() => resolve(null), o.sliceMs ?? TAKE_WORK_SLICE_MS);
        }),
      ]);
      clearTimeout(timer);
      if (!answer) return { done: false, job: id };
      jobs.delete(id);
      return { done: true, ...answer };
    },
  };
}

/** How long the overlord waits for a minion's ordinary agent turn. */
export const AGENT_TURN_WAIT_MS = 20 * 60_000;
/** An explore turn runs the whole exploring session on the minion (up to the explore maximum, plus the owner's approval): the wait is that plus 5 minutes. */
export const EXPLORE_TURN_WAIT_MS = EXPLORE_MAX_MS + 5 * 60_000;

/** The overlord's side of Agent Chat to a minion: an explore request gets the longer wait, every other turn the ordinary one. */
export function createChatAgentTurns(d: { sendRun: (node: string, payload: Record<string, unknown>) => Promise<unknown> }): ReturnType<typeof createAgentTurnRemote> {
  const normal = createAgentTurnRemote({ sendRun: d.sendRun, timeoutMs: AGENT_TURN_WAIT_MS });
  const explore = createAgentTurnRemote({ sendRun: d.sendRun, timeoutMs: EXPLORE_TURN_WAIT_MS });
  return {
    // the same test the minion makes (wire_ui_minion exploringTurn): a work task's turn is never an explore turn
    remote: (node, req) => (!req.session_id.startsWith("work:") && (matchExplore(splitCanvasHint(req.prompt).text) || asksSource(req.prompt)) ? explore.remote(node, req) : normal.remote(node, req)),
    onOut: (payload, from) => {
      const a = normal.onOut(payload, from);
      const b = explore.onOut(payload, from);
      return a || b;
    },
    dispose: () => {
      normal.dispose();
      explore.dispose();
    },
  };
}

type ChatMissionService = {
  listMissions?: (o?: { includeArchived?: boolean }) => Promise<Array<Record<string, any>>> | Array<Record<string, any>>;
  archiveMission?: (id: string, actor?: string) => unknown;
  unarchiveMission?: (id: string, actor?: string) => unknown;
  deleteMission?: (id: string, actor?: string) => unknown;
  cleanupMissions?: (input: { keep?: string[] }, actor?: string) => unknown;
  deleteArchivedMissions?: (actor?: string) => unknown;
  missionLineNames?: (id: string) => { run(task_id: string | undefined): number | undefined } | undefined;
  missionMachine?: (id: string) => Promise<{ node: string; name: string } | null>;
};

/**
 * The host of the chat's destructive words. Missions with their run counts (missions.ts missionLineNames: the run a
 * mission is on; a mission that never started has none), the machines fleet.status lists (this machine by its host name), and the
 * actions themselves. The actor is "human:<login>", as routes.ts records a button's click.
 */
export function chatActionHostOf(d: { router: unknown; fleetStatus: () => Promise<unknown>; coreCall: (method: string, params: Record<string, unknown>) => Promise<unknown> }): ChatActionHost {
  const svc = (d.router && typeof d.router === "object" ? d.router : {}) as ChatMissionService;
  const actor = (by: string): string => (by.startsWith("human:") ? by : `human:${by}`);
  const status = async () => ((await d.fleetStatus().catch(() => null)) ?? {}) as { node_id?: string; host?: string; nodes?: Array<{ node_id?: string; host?: string; name?: string; state?: string }> };
  const host: ChatActionHost = {
    async missions(): Promise<ChatActionMission[]> {
      if (!svc.listMissions) return [];
      const list = await svc.listMissions({ includeArchived: true });
      return Promise.all(list.map(async (m): Promise<ChatActionMission> => {
        const id = String(m.mission_id);
        const run = Number(svc.missionLineNames?.(id)?.run(undefined) ?? 1) || 1;
        const started = !(m.state === "draft" || m.state === "planned");
        const node = m.state === "running" && svc.missionMachine ? (await svc.missionMachine(id).catch(() => null))?.node : undefined;
        return {
          id,
          name: String(m.name || m.objective || m.text || id).trim(),
          archived: m.archived === true,
          ...(typeof m.state === "string" ? { state: m.state } : {}),
          runs: Math.max(0, started ? run : run - 1),
          ...(m.created_at !== undefined ? { created_at: m.created_at } : {}),
          ...(node ? { nodes: [node] } : {}),
        };
      }));
    },
    async machines() {
      const st = await status();
      const out: Array<{ node: string; name: string }> = [];
      if (st.node_id) out.push({ node: st.node_id, name: st.host || os.hostname() || st.node_id });
      for (const n of st.nodes ?? []) if (n.node_id && n.state !== "revoked" && n.node_id !== st.node_id) out.push({ node: n.node_id, name: n.host || n.name || n.node_id });
      return out;
    },
    restartAgents: async (node, by) => {
      // this machine's own id restarts this machine (no node), as POST /ops/restart without one
      const self = (await status()).node_id;
      return d.coreCall("node.restart", { target: "aux", ...(node && node !== self ? { node } : {}), reason: `owner asked in the chat (by ${by.replace(/^human:/, "")})` });
    },
  };
  if (svc.archiveMission) host.archive = (id, by) => svc.archiveMission!(id, actor(by));
  if (svc.unarchiveMission) host.restore = (id, by) => svc.unarchiveMission!(id, actor(by));
  if (svc.deleteMission) host.delete = (id, by) => svc.deleteMission!(id, actor(by));
  if (svc.cleanupMissions) host.cleanup = (keep, by) => svc.cleanupMissions!({ keep }, actor(by));
  if (svc.deleteArchivedMissions) host.deleteArchived = (by) => svc.deleteArchivedMissions!(actor(by));
  return host;
}

/** The agent (profile) that runs the main machine's exploring turns: its pane acts reach the pane controller as this agent id. */
export const OVERLORD_EXPLORE_AGENT = "overlord";

/**
 * "Explore this app" on the main machine. The exploring run is bound to the agent that runs its
 * turns (`agent`, as the minion's explore chat passes it), so that agent's pane acts are the exploring run's own (holds.bindAgent);
 * without it every act of the explore was another session's and was refused with a second tab opened.
 */
export function overlordExploreChat(o: {
  session: Parameters<typeof createExploreChat>[0]["session"];
  /** The overlord's agent turn (RunTurnFn shape), run on OVERLORD_EXPLORE_AGENT for the chat session `assist:<session_id>`. */
  runTurn: (req: { mission_id: string; prompt: string; attempt: number; profile: string; session_id: string }) => Promise<{ text: string; stop_reason?: string }>;
  cancel?: (session_id: string) => Promise<void>;
  skillText?: Parameters<typeof createExploreChat>[0]["skillText"];
  /** Tests: the node's holds, timer and rounds (createExploreChat's own deps). */
  extra?: Partial<Parameters<typeof createExploreChat>[0]>;
}): (i: { text: string; session_id: string; canvasPane?: string }) => Promise<string | null> {
  const chat = createExploreChat({
    session: o.session,
    turn: async (req) => {
      const out = await o.runTurn({ mission_id: `assist:${req.session_id}`, prompt: req.prompt, attempt: 1, profile: OVERLORD_EXPLORE_AGENT, session_id: req.session_id });
      return { text: out.text, ...(out.stop_reason !== undefined ? { stop_reason: out.stop_reason } : {}) };
    },
    ...(o.cancel ? { cancel: o.cancel } : {}),
    ...(o.skillText ? { skillText: o.skillText } : {}),
    ...(o.extra ?? {}),
  } as Parameters<typeof createExploreChat>[0]);
  return (i) => chat({ ...i, agent: OVERLORD_EXPLORE_AGENT, asked_here: true }); // K2: the owner typed it in this machine's chat
}

export interface UiOverlordDeps {
  port: FleetCorePort;
  append: (events: Array<{ kind: string; payload: Record<string, unknown>; [k: string]: unknown }>) => Promise<unknown>;
  /** The mission web service (missions.web). */
  router: unknown;
  /** The replicated ledger reader. */
  ledger: unknown;
  /** fleet.status through the core port. */
  fleetStatus: () => Promise<unknown>;
  /** The overlord agent turn function missions.ts builds from wire_turns.ts; absent without a model. */
  runTurn?: RunTurnFn;
  /** /stop, /steer and /btw of Agent Chat reach the live assist agent through this (mission/src/assist/control.ts assistControlFromTurns). */
  control?: import("../../mission/src/assist/assist.ts").AssistControl;
  /** Owner turns (agent_control.ts): while an overlord helper turn runs, its native pane actions count as the owner's and are reported back. */
  ownerTurns?: Pick<OwnerTurns, "begin">;
  config: unknown;
  onError: (err: unknown) => void;
  /** aux config dir (models.toml, agents/) and state dir (welcome.json, assist.json, team.json). */
  configDir?: string;
  stateDir?: string;
  /** Core socket for the model list (GET /egress/<provider>/v1/models; the core adds the key). startMissions passes ctx.core.endpoint (the aux unit's --socket); else $TRELLIS_CORE_SOCKET (set only when something exports it). */
  coreEndpoint?: string;
  /** Overrides the egress fetch of the model list (tests). */
  modelsGet?: ModelsGet;
  /** How long the owner's Open app waits for the minion to answer (default 30 s: a pane launch plus its first snapshot). */
  openAppTimeoutMs?: number;
  /** The overlord's own A10 pane controller (main.ts startPanes -> startServices -> startMissions); absent when [pane] is off. */
  /** Prototype open mode for Open app (no allow step); default: env TRELLIS_PROTOTYPE_OPEN=1. Demos only. */
  prototypeOpen?: boolean;
  localPanes?: (() => OpenAppPanes | null | undefined) | OpenAppPanes | null;
  /** The main machine's own Windows desktop (a getter: it starts with the pane service); Open app starts a desktop app on it. */
  localDesktop?: () => import("../../mission/src/openapp/minion.ts").OpenAppDesktop | null | undefined;
  /** Attached browser tabs of the main machine, for Agent Chat's prompt (browser extension). */
  browserTabs?: () => Array<{ pane_id: string; app: string; url: string; title: string }>;
  /** Connected browser add-on version status for Agent Chat (default: getRegisteredBrowserStatus). */
  browserStatus?: () => ExtStatusSummary | null | undefined;
  /** Approvals Agent Chat lists with Approve / Deny: the overlord's own panes announce into it and a
   * minion's notices arrive over the fleet while its pane action waits. The page decides through the core canvas route. */
  approvals?: ChatApprovals;
  /** The mission's own chat lines, merged into Agent Chat of the Operate page and the side panel (missions.ts: MissionChat.list). */
  missionFeed?: (mission_id: string) => readonly MissionFeedLine[];
  /** The node's context meter bound to GET /mission/api/context (default: the node's one, fed by api.ts). */
  contextMeter?: ContextMeterPort;
  /** Receives the `terminal` SSE event {request_id, state}. */
  publish?: (ev: { event: "terminal"; request_id: string; state: TerminalState }) => void;
  /** The clock and the job file of Agent Chat's watch jobs (tests use a fake clock and an in-memory store). */
  work?: { now?: () => number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void; store?: WorkStore; /** D38: how long a hand-off waits for the machine agent's answer (default 10 minutes). */ resultWaitMs?: number; /** D38: how often the main machine's own task results are looked up in the ledger (default 1500). */ selfPollMs?: number };
  /** How long the planner waits for a machine's answer about its learned skills (default 3.5 s). */
  skillsTimeoutMs?: number;
  /** This machine's name on the skills it shares (default: the host name). */
  machineName?: string;
  /** Override isolation config file path (tests). */
  isolationFile?: string;
  /** The fast path of watch jobs (tests). Default: <stateDir>/fast.json for the settings and the JEV decider through the core egress. */
  fast?: { settings: () => QuickSettings; yesno?: QuickPort["yesno"]; audit?: (payload: Record<string, unknown>) => void | Promise<void>; decider?: Pick<ReturnType<typeof createFastDecider>, "choose" | "yesno"> };
}

export interface UiOverlordHandle extends Disposer {
  /** The UI routes; true when one answered. */
  http(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean>;
  /** asks one machine for its learned skills of an app over terminal.run / terminal.out (read-only; rejects when it does not answer in time). */
  askSkills: AskSkills;
  /** The realm's skill sync (absent without a state dir). */
  skillSync?: SkillSync;
}

type Handler = (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>;

// The core validates every fleet payload against its schema (payloads/terminal.run.json requires request_id, command and
// approved_by), so the open_app/close_app carrier must satisfy it. `command` is only a marker: the minion handles
// open_app/close_app before any terminal handler sees the payload (wire_ui_minion.ts), so it is never run.
export function openAppCarrier(requestId: string, msg: { open_app?: unknown; close_app?: unknown }): Record<string, unknown> {
  const body = (msg.open_app ?? msg.close_app) as { by?: unknown } | undefined;
  const by = typeof body?.by === "string" && body.by ? body.by : "owner";
  return { request_id: requestId, command: msg.open_app ? "open_app" : "close_app", approved_by: `human:${by}`, ...msg };
}

function memWorkStore(): WorkStore {
  let jobs: WorkJob[] = [];
  return { read: async () => jobs, write: async (j) => { jobs = JSON.parse(JSON.stringify(j)); } };
}

/** The text of a finished task: the runner stores {summary} (or plain text) as the result blob; read whole, never cut. */
export function resultTextOf(blob: string): string {
  const t = blob.trim();
  try {
    const j = JSON.parse(t) as { summary?: unknown; text?: unknown };
    if (j && typeof j === "object") {
      if (typeof j.summary === "string") return j.summary.trim();
      if (typeof j.text === "string") return j.text.trim();
    }
  } catch { /* plain text */ }
  return t;
}

function decodeBlob(r: unknown): string {
  if (typeof r === "string") return r;
  const o = (r ?? {}) as Record<string, unknown>;
  if (typeof o.text === "string") return o.text;
  if (typeof o.data === "string") return o.encoding === "utf8" ? o.data : Buffer.from(o.data, "base64").toString("utf8");
  return "";
}

/**
 * The Operation page has ONE canvas. A second slot that an older Kheira saved in
 * canvas-state.json is left out of every view (it loads without error and is simply not shown); setting the second slot over the API
 * answers 400 (the shared state code still knows the old slot, so the clean-up finder can clear a stale one).
 */
export function oneCanvasState(inner: CanvasState): CanvasState {
  const noSecond = (): never => {
    throw Object.assign(new Error("there is one canvas: slot must be main"), { status: 400, code: "E_BAD_REQUEST" });
  };
  return {
    ...inner,
    async view(missionId) {
      const v = await inner.view(missionId);
      return { ...v, slots: v.slots.main === undefined ? {} : { main: v.slots.main } };
    },
    async setSlot(missionId, slot, key) {
      if (slot !== "main") noSecond();
      return inner.setSlot(missionId, slot, key);
    },
    async addOwnerPane(missionId, row, slot) {
      if (slot !== undefined && slot !== "main") noSecond();
      return inner.addOwnerPane(missionId, row, slot);
    },
  };
}

export function wireUiOverlord(deps: UiOverlordDeps): UiOverlordHandle {
  const { port, onError } = deps;
  let machinesWarned = false;
  const owner = (req: http.IncomingMessage): string | null => {
    const raw = req.headers["trellis-login"];
    return typeof raw === "string" && raw.trim() !== "" ? raw.trim() : null;
  };
  const web = deps.router as { listMissions?: () => Promise<Array<{ mission_id: string }>> | Array<{ mission_id: string }> } | undefined;
  // Bind the node's meter late on the mission service, like selection and welcome (routes.ts reads service.contextMeter)
  if (deps.router && typeof deps.router === "object") (deps.router as { contextMeter?: ContextMeterPort }).contextMeter = deps.contextMeter ?? nodeContextMeter();
  const handlers: Handler[] = [];
  const disposers: Array<() => void> = [];
  // fast.json is read through one reader; the settings route (mount "fast") drops it after a write so the change is seen at once.
  let fastReader: { get(): { mode: QuickSettings["mode"]; readings: QuickSettings["readings"]; daily_cap_usd: number } } | undefined;
  let fastModel: (() => string | undefined) | undefined;
  const mount = (name: string, build: () => Handler): void => {
    try { handlers.push(build()); } catch (err) { onError(Object.assign(new Error(`ui ${name}: ${(err as Error).message}`), { cause: err })); }
  };

  const team = (() => {
    try {
      return createTeam({
        ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
        invites: () => port.call("fleet.invites", {}),
        fleetStatus: deps.fleetStatus,
      });
    } catch (err) { onError(err); return null; }
  })();

  mount("welcome", () => {
    if (deps.configDir) { try { ensureOverlordAgentProfiles(deps.configDir); } catch (err) { onError(err); } }
    const endpoint = deps.coreEndpoint ?? process.env.TRELLIS_CORE_SOCKET?.trim() ?? "";
    const modelsGet: ModelsGet | null = deps.modelsGet ?? (endpoint ? egressModelsGet(endpoint) : null);
    const models = createModelsCatalog({
      get: modelsGet ?? (async () => { throw new Error("no core socket"); }),
      ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
    });
    const welcome = createWelcome({
      modelInfo: (provider, model) => models.info(provider, model),
      ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
      ...(deps.configDir ? { configDir: deps.configDir } : {}),
      agents: ["overlord", ASSIST_PROFILE, WORKER_PROFILE],
    });
    const flow = createFlow({
      welcomeDone: async () => (await welcome.get()).done,
      setupComplete: () => welcome.setupComplete(),
      missionId: async () => {
        const list = (await web?.listMissions?.()) ?? [];
        return list.length ? list[list.length - 1]!.mission_id : null;
      },
      team: async () => {
        // a core that cannot answer must not make the page gate answer 500: count it as an empty team
        try {
        const t = team ? await team.list() : { size: 0, members: [] as Array<{ state: string }> };
        const joined = t.members.filter((m) => m.state === "joined").length;
        const invited = t.members.filter((m) => m.state === "joined" || m.state === "pending" || m.state === "request_sent").length;
        return { size: t.size, joined, invited };
        } catch { return { size: 0, joined: 0, invited: 0 }; }
      },
      // Real fleet.status on an overlord (core fleetd.Status): nodes[] = registry.Node {node_id, state: pending|active|quarantined|revoked, ...}
      // (no role field: every row is a minion) and health[] = heartbeat.NodeState {node_id, state: healthy|unhealthy, missed, ...}.
      // Online = registry-active and not reported unhealthy (session down).
      machinesOnline: async () => {
        try {
        const st = ((await deps.fleetStatus()) ?? {}) as { nodes?: Array<{ node_id?: string; state?: string }>; health?: Array<{ node_id?: string; state?: string }> };
        const down = new Set((st.health ?? []).filter((h) => h.state === "unhealthy").map((h) => h.node_id));
        return (st.nodes ?? []).filter((n) => n.state === "active" && !down.has(n.node_id)).length;
        } catch (err) {
          if (!machinesWarned) { machinesWarned = true; console.warn(`mission: fleet.status failed, machines_online answers 0: ${(err as Error).message}`); }
          return 0;
        }
      },
    });
    const isolation = createIsolationController({
      coreCall: (m, p) => port.call(m, p),
      ...(deps.isolationFile ? { filePath: deps.isolationFile } : {}),
    });
    const api = { welcome, flow, owner, models, isolation };
    // The page gate in mission/src/web/routes.ts reads service.welcome (GET /mission/, setup.html, operate.html).
    if (deps.router && typeof deps.router === "object") (deps.router as { welcome?: unknown }).welcome = api;
    return (req, res) => handleWelcome(api, req, res);
  });

  const localPanes = (): PaneOpPanes | null | undefined => (typeof deps.localPanes === "function" ? deps.localPanes() : deps.localPanes) as unknown as PaneOpPanes | null | undefined;
  // pane actions of Agent Chat on a minion's pane: answers carry pane_op_result, told apart like open_app_result
  const paneOpPending = new Map<string, { node: string; resolve: (r: PaneOpResult) => void; extend: (ms: number) => void }>();
  const selfIds = new Set<string>(["overlord"]);
  const isSelf = async (node: string): Promise<boolean> => {
    if (selfIds.has(node)) return true;
    const st = ((await Promise.resolve(deps.fleetStatus()).catch(() => undefined)) ?? {}) as { node_id?: string };
    const hello = (await Promise.resolve(port.call("core.hello", {})).catch(() => undefined)) as { node_id?: string } | undefined;
    for (const id of [st.node_id, hello?.node_id]) if (typeof id === "string" && id) selfIds.add(id);
    return selfIds.has(node);
  };
  const paneTimeoutMs = deps.openAppTimeoutMs ?? 30_000;
  const remotePane = (node: string, op: Parameters<typeof paneOpCarrier>[1]): Promise<PaneOpResult> =>
    new Promise<PaneOpResult>((resolve, reject) => {
      const requestId = `pane_${randomUUID().slice(0, 12)}`;
      const onTimeout = (): void => { paneOpPending.delete(requestId); reject(new Error(`E_TIMEOUT: ${node} did not answer in ${Math.round(paneTimeoutMs / 1000)} s`)); };
      let timer = setTimeout(onTimeout, paneTimeoutMs);
      timer.unref?.();
      // The minion's action waits on an approval: the owner has that long to decide, so the wait grows with it.
      const extend = (ms: number): void => { clearTimeout(timer); timer = setTimeout(onTimeout, ms); timer.unref?.(); };
      paneOpPending.set(requestId, { node, extend, resolve: (r) => { clearTimeout(timer); resolve(r); } });
      Promise.resolve(port.call("fleet.send", { kind: "terminal.run", to: node, payload: paneOpCarrier(requestId, op) })).catch((err) => {
        clearTimeout(timer);
        paneOpPending.delete(requestId);
        reject(err instanceof Error ? err : new Error(String(err)));
      });
    });
  disposers.push(() => { for (const w of paneOpPending.values()) w.resolve({ error: { code: "E_UNAVAILABLE", message: "the overlord is shutting down" } }); paneOpPending.clear(); });

  // Agent Chat talks to a machine's own agent over the same terminal.run / terminal.out path (agent_turn).
  // An exploring turn on a minion runs up to the explore maximum (plus the owner's approval), so it waits longer (EXPLORE_TURN_WAIT_MS) than an ordinary turn (AGENT_TURN_WAIT_MS)
  const agentTurn = createChatAgentTurns({ sendRun: (node, payload) => Promise.resolve(port.call("fleet.send", { kind: "terminal.run", to: node, payload })) });
  disposers.push(() => agentTurn.dispose());
  // The planner asks a machine for its learned skills (plan/skills_remote.ts); the answer comes back on terminal.out as skills_result
  const skillsRemote = createSkillsRemote({
    send: (node, payload) => Promise.resolve(port.call("fleet.send", { kind: "terminal.run", to: node, payload })),
    ...(deps.skillsTimeoutMs ? { timeoutMs: deps.skillsTimeoutMs } : {}),
  });
  disposers.push(() => skillsRemote.dispose());
  const talkMachines = async (): Promise<Array<{ node: string; name?: string; online: boolean }>> => {
    const st = ((await Promise.resolve(deps.fleetStatus()).catch(() => undefined)) ?? {}) as { nodes?: Array<{ node_id?: string; state?: string; name?: string }>; health?: Array<{ node_id?: string; state?: string }> };
    const down = new Set((st.health ?? []).filter((h) => h.state === "unhealthy").map((h) => h.node_id));
    // The Team page's member name for a node beats the node's own name (a raw n_... key is never shown)
    const names = new Map<string, string>();
    try {
      const t = team ? await team.list() : null;
      for (const m of t?.members ?? []) if (m.node_id && m.name) names.set(m.node_id, m.name);
      if (t?.overlord?.node_id && t.overlord.name) names.set(t.overlord.node_id, t.overlord.name);
    } catch { /* names fall back to the node's own */ }
    const out: Array<{ node: string; name?: string; online: boolean }> = [];
    if (deps.runTurn) {
      await isSelf("");
      const self = [...selfIds].find((id) => id !== "overlord");
      if (self) out.push({ node: self, name: names.get(self) ?? "main machine", online: true });
    }
    for (const n of st.nodes ?? []) {
      if (!n.node_id || selfIds.has(n.node_id) || n.state === "revoked") continue;
      const nm = names.get(n.node_id) ?? n.name;
      out.push({ node: n.node_id, ...(nm ? { name: nm } : {}), online: n.state === "active" && !down.has(n.node_id) });
    }
    return out;
  };
  // This machine keeps the realm copy of every learned skill,
  // installs it on itself and on every other machine, every 60 s and when a machine (re)connects.
  let skillSync: SkillSync | undefined;
  if (deps.stateDir) {
    const stateDir = deps.stateDir;
    const machine = deps.machineName ?? os.hostname();
    const append = (events: never): unknown => deps.append(events);
    const self = createNodeSkillShare({
      call: (method, params) => port.call(method, params as never),
      append,
      stateDir,
      ...(deps.configDir ? { configDir: deps.configDir } : {}),
      machine,
      panes: localPanes,
    });
    setNodeSkillShare(self);
    skillSync = createSkillSync({
      realmDir: () => path.join(stateDir, "realm-skills"),
      self: { name: machine, port: self },
      machines: async () => {
        await isSelf(""); // learns this node's own ids, so it is not also asked over the channel
        return (await talkMachines()).filter((m) => !selfIds.has(m.node));
      },
      remote: (node) => skillsRemote.port(node),
      append: async (events) => append(events as never),
      enabled: () => skillShareEnabled(deps.configDir),
      onError,
    });
    const stop = skillSync.start();
    const sync = skillSync;
    setNodeSkillSync(sync); // R141: "delete all learned skills" marks every realm skill deleted
    disposers.push(() => {
      stop();
      if (nodeSkillShare() === self) setNodeSkillShare(null);
      if (nodeSkillSync() === sync) setNodeSkillSync(null);
    });
  }
  let chatWork: ChatWork | null = null;
  const missionBrief = async (mission_id: string): Promise<string> => {
    const svc = deps.router as { getPlan?: (id: string) => Promise<{ mission: Record<string, any>; plan: { steps: Array<Record<string, any>> } | null } | null> | null } | undefined;
    const got = svc?.getPlan ? await Promise.resolve(svc.getPlan(mission_id)).catch(() => null) : null;
    if (!got) return "";
    const m = got.mission;
    const list = (a: unknown): string => (Array.isArray(a) && a.length ? a.map((x) => `  - ${typeof x === "string" ? x : JSON.stringify(x)}`).join("\n") : "  (none)");
    const lines = [`Mission: ${m.name ?? m.mission_id} (${m.state ?? "unknown"})`, `Objective: ${m.objective ?? m.text ?? ""}`,
      "Sub objectives:", list(m.sub_objectives), "Success criteria:", list(m.success_criteria), "Apps:", list(m.apps), "Plan steps (machine = assignee):"];
    for (const s of got.plan?.steps ?? []) lines.push(`  ${s.step_no}. [${s.assignee}] ${s.instruction}${s.task_id ? ` (task ${s.task_id})` : ""}`);
    if (!got.plan?.steps?.length) lines.push("  (no plan yet)");
    const stat = (svc as { missionStatus?: (id: string) => { task_states?: Array<Record<string, any>>; findings?: Array<Record<string, any>> } } | undefined)?.missionStatus;
    const st = stat ? await Promise.resolve().then(() => stat.call(svc, mission_id)).catch(() => null) : null;
    lines.push("Task states:");
    for (const t of st?.task_states ?? []) lines.push(`  ${t.task_id}: ${t.state}${t.block_reason ? ` (${t.block_reason})` : ""}`);
    if (!st?.task_states?.length) lines.push("  (no tasks running yet)");
    for (const j of chatWork?.jobs(mission_id) ?? []) lines.push(`Chat job on ${j.machine_name} (${j.state}${j.stop_reason ? `: ${j.stop_reason}` : ""}): ${j.instruction.slice(0, 120)}; tell the owner when ${j.report_when}; every ${j.every_minutes} min, ${j.checks} checks${j.last_status ? `, last look: ${j.last_status}` : ""}`);
    lines.push("Recent findings:");
    for (const f of st?.findings ?? []) lines.push(`  - ${f.task_id}: ${String(f.text).slice(0, 300)}`);
    if (!st?.findings?.length) lines.push("  (none yet)");
    return lines.join("\n").slice(0, 12000);
  };
  mount("assist", () => {
    const runTurn = deps.runTurn;
    // One fast.json reader and one JEV decider for the whole overlord: the watch jobs (monitor) and the skill-route shadow
    // share the same daily cap numbers. fast.json mode is off by default; nothing below does anything while it is off.
    const fastSettings = (): QuickSettings => {
      if (deps.fast) return deps.fast.settings();
      if (!deps.stateDir) return { mode: "off", readings: "off" };
      fastReader ??= createFastSettingsReader({ file: path.join(deps.stateDir, FAST_SETTINGS_FILE) });
      const g = fastReader.get();
      return { mode: g.mode, readings: g.readings };
    };
    // the daily cap the owner set through the settings route lives in fast.json; read it from the same reader (0.5 when there is none)
    const fastCap = (): number => {
      if (!deps.stateDir) return 0.5;
      fastReader ??= createFastSettingsReader({ file: path.join(deps.stateDir, FAST_SETTINGS_FILE) });
      return fastReader.get().daily_cap_usd;
    };
    let jevDecider: ReturnType<typeof createFastDecider> | undefined;
    const jev = (): Pick<ReturnType<typeof createFastDecider>, "choose" | "yesno"> | undefined => {
      if (deps.fast?.decider) return deps.fast.decider;
      if (!deps.coreEndpoint) return undefined;
      return (jevDecider ??= createFastDecider({
        fetch: makeCoreFetch(deps.coreEndpoint, "jev", "model"),
        settings: () => ({ mode: fastSettings().mode, readings: fastSettings().readings, provider: "typesafe", daily_cap_usd: fastCap() }),
        append: (kind, payload) => deps.append([{ kind, payload }]),
        ...(deps.stateDir ? { todayFile: path.join(deps.stateDir, FAST_TODAY_FILE) } : {}),
      }));
    };
    // The skill router in WATCH-ONLY mode for this machine's own Agent Chat turns. It never acts: it records what it
    // would have picked and whether the big model's own run_skill agreed.
    const fastRoute = deps.stateDir
      ? ((): ReturnType<typeof createFastRoute> => {
          const r = createRouteFast({
            decider: { choose: (q) => jev()?.choose(q as never) ?? Promise.resolve({ fallback: "no_egress" }), yesno: (q) => jev()?.yesno(q as never) ?? Promise.resolve({ fallback: "no_egress" }) },
            candidates: createCandidateSource({
              skillsDir: sharedSkillsDir(resolveAuxStateDir(deps.stateDir)),
              openApps: () => (localPanes()?.list?.() ?? []).map((row) => (typeof row["app"] === "string" ? row["app"] : "")).filter(Boolean),
            }),
          });
          fastModel = r.model;
          return createFastRoute({
            settings: fastSettings,
            router: r.router,
            observe: observeSessionEvents,
            append: (kind, payload) => (deps.fast?.audit ? deps.fast.audit(payload) : deps.append([{ kind, payload }])),
            model: r.model,
            ...(deps.stateDir ? { stateDir: resolveAuxStateDir(deps.stateDir) } : {}),
            // Mode "on" runs a confident skill pick through the run_skill tool of this machine's own agent
            act: {
              agent: () => "overlord",
              panes: () => localPanes()?.list?.() ?? [],
              host: () => localPanes() as never,
              machine: () => os.hostname(),
            },
          });
        })()
      : null;
    const routedTurn = createAgentTurnRouter({
      isSelf,
      local: ((turn: (req: AgentTurnReq) => Promise<string>) => (fastRoute ? fastRoute.wrap(turn) : turn))(async (req) => {
        if (!runTurn) throw new Error("the main machine has no agent ready");
        return (await runTurn({ mission_id: `assist:${req.session_id}`, prompt: withPlainRule(req.prompt, req.session_id), attempt: 1, profile: "overlord", ...(req.recall_text ? { recall_text: req.recall_text } : {}) })).text;
      }),
      remote: (node, req) => agentTurn.remote(node, req),
    });
    // "use source code <folder>" is matched in code (assist/source_chat.ts), like "explore this app". On this machine it is
    // answered here after ONE approval card; a request for another machine goes to that machine's own node (wire_ui_minion.ts).
    const sourceChat = createNodeSourceChat({
      host: nodeSourceHost,
      // SRC-5: the source run is on the record (source_* ledger events), like exploring's.
      audit: (kind, payload) => deps.append([{ kind, payload }] as never),
      share: async () => {
        if (!skillSync || !skillShareEnabled(deps.configDir)) return { machines: 0, off: true };
        await skillSync.tick();
        return { machines: skillSync.machines().filter((m) => m.shares).length };
      },
    });
    disposers.push(() => sourceChat.close());
    const machineTurn: typeof routedTurn = async (node, prompt, session, recall_text) => {
      if (!session.startsWith("work:") && sourceChat.asks(prompt) && (await isSelf(node))) {
        const said = await sourceChat.run({ prompt, session_id: session });
        if (said !== null) return said;
      }
      return routedTurn(node, prompt, session, recall_text);
    };
    // Chat instructions become mission work. The mission service makes the task; ChatWork keeps the watch jobs.
    const svc = deps.router as {
      takeWork?: (i: { mission_id: string; node: string; machine_name: string; request: unknown; by?: string; nonce?: string }) => Promise<{ task_id: string; was: string }>;
      recordFinding?: (i: { mission_id: string; task_id: string; text: string }) => Promise<unknown>;
      cancelWorkTask?: (task_id: string, node: string) => Promise<unknown>;
      getPlan?: (id: string) => Promise<{ mission: Record<string, any> } | null> | { mission: Record<string, any> } | null;
      stopIfOpen?: (mission_id: string, actor: string) => Promise<{ said: string } | null>;
      /** One run per mission (missions.ts runBusy / planRun). */
      runBusy?: (mission_id: string) => string | null;
      planRun?: (mission_id: string, by?: string) => Promise<{ said: string }>;
      /** Mission chat words that answer the waiting step, the mission's name and machine, the live missions (missions.ts). */
      missionAct?: (mission_id: string, words: string, by: string) => Promise<string | null>;
      missionName?: (mission_id: string) => string | undefined;
      missionMachine?: (mission_id: string) => Promise<{ node: string; name: string } | null>;
      liveMissions?: () => Array<{ mission_id: string; name: string; waiting: boolean }>;
      missionOnNode?: (node: string | undefined) => string | undefined;
      /** The missions with a Talk to entry, and how a mission's lines are named (missions.ts). */
      openMissions?: () => Array<{ mission_id: string; name: string; state?: string; waiting?: boolean }>;
      missionLineNames?: (mission_id: string) => MissionLineNames;
    };
    let assistRef: { postAgent?: (sid: string, text: string) => Promise<void> } | null = null;
    let work: AssistWork | undefined;
    // The owner requests each chat is answering now, oldest first (a chat answers one at a time). take_work reads the
    // mission and the owner from the oldest one; what one request already handed out or asked for is kept with it.
    interface HandTurn { mission_id?: string; by?: string; handed: Set<string>; planAsked?: string; busySaid?: boolean }
    const handTurns = new Map<string, Map<symbol, HandTurn>>();
    // The end of a task handed to a machine's agent. A hand-off that waits (`done`) gets the answer; a job that does
    // not wait (the owner talked to the machine directly, the mission agent took work) has its answer posted into that chat.
    const waiting = new Map<string, { label: string; resolve: (d: WorkDone) => void; timer: NodeJS.Timeout }>();
    const relaying = new Map<string, { label: string; session_id: string }>();
    const taskEnded = async (kind: string, p: Record<string, unknown>): Promise<void> => {
      const task_id = typeof p.task_id === "string" ? p.task_id : "";
      const w = waiting.get(task_id);
      const rl = relaying.get(task_id);
      if (!w && !rl) return;
      let text = "";
      let outcome: WorkDone["outcome"] = "done";
      if (kind === "task.blocked") {
        outcome = "blocked";
        text = `It could not finish${typeof p.detail === "string" && p.detail ? `: ${p.detail}` : typeof p.block_reason === "string" && p.block_reason ? ` (${p.block_reason})` : ""}.`;
      } else if (typeof p.text === "string" && p.text.trim()) {
        // The machine's runner carries the full answer in the task.result itself; its result blob stays in THAT machine's core.
        text = p.text.trim();
      } else if (typeof p.result_ref === "string" && p.result_ref) {
        // a result without text (an older minion): the blob is only readable when it happens to be in this core (the main machine)
        try { text = resultTextOf(decodeBlob(await port.call("blob.get", { ref: p.result_ref }))); } catch (err) { onError(err); }
      }
      if (kind === "task.result" && p.outcome !== undefined && p.outcome !== "done") outcome = "blocked";
      if (w) { clearTimeout(w.timer); waiting.delete(task_id); w.resolve({ text, outcome }); }
      if (rl) {
        relaying.delete(task_id);
        await assistRef?.postAgent?.(rl.session_id, applyNamePrefix(text || (outcome === "done" ? "Done." : "It stopped without an answer."), rl.label));
      }
    };
    // A task run on the overlord's OWN node never arrives through port.subscribe (its runner loops straight back into the task
    // queue, fleet.ts selfSender), so its end is read from the ledger (task_result / task_blocked) until every such hand-off is over.
    const selfTasks = new Set<string>();
    let selfCursor = 0;
    let selfTimer: NodeJS.Timeout | null = null;
    const pollSelf = async (): Promise<void> => {
      for (const id of [...selfTasks]) if (!waiting.has(id) && !relaying.has(id)) selfTasks.delete(id);
      if (selfTasks.size === 0) { if (selfTimer) clearInterval(selfTimer); selfTimer = null; return; }
      for (;;) {
        const res = (await port.call("ledger.read", { from_seq: selfCursor + 1, limit: 500, filter: { kinds: ["task_result", "task_blocked"] } })) as { events?: Array<{ seq: number; kind: string; payload?: unknown }> } | undefined;
        const page = Array.isArray(res?.events) ? res!.events! : [];
        for (const ev of page) {
          selfCursor = Math.max(selfCursor, Number(ev.seq) || 0);
          const p = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
          const id = typeof p.task_id === "string" ? p.task_id : "";
          if (!selfTasks.has(id)) continue;
          selfTasks.delete(id);
          await taskEnded(ev.kind === "task_blocked" ? "task.blocked" : "task.result", p);
        }
        if (page.length < 500) break;
      }
    };
    const watchSelf = (task_id: string, from: number): void => {
      if (selfTasks.size === 0) selfCursor = from;
      selfTasks.add(task_id);
      if (selfTimer) return;
      const ms = deps.work?.selfPollMs ?? 1500;
      selfTimer = setInterval(() => { void pollSelf().catch(onError); }, ms);
      selfTimer.unref?.();
    };
    disposers.push(() => { if (selfTimer) clearInterval(selfTimer); selfTimer = null; selfTasks.clear(); });
    disposers.push(port.subscribe(["task.result", "task.blocked"], (d) => { void taskEnded(d.envelope.kind, (d.envelope.payload ?? {}) as Record<string, unknown>).catch(onError); }));
    disposers.push(() => { for (const w of waiting.values()) { clearTimeout(w.timer); w.resolve({ text: "The overlord is shutting down.", outcome: "timeout" }); } waiting.clear(); });
    // Watch jobs check with a learned read op and a rule in code; fast.json (mode off by default) turns it on.
    const quick = ((): QuickPort => {
      const f = deps.fast;
      const settings = fastSettings;
      let unknownKind = false;
      const audit = async (payload: Record<string, unknown>): Promise<void> => {
        if (f?.audit) return void (await f.audit(payload));
        if (unknownKind) return;
        try { await deps.append([{ kind: "fast_decision", payload }]); } catch (err) {
          if (/kind/i.test(String((err as Error)?.message ?? ""))) unknownKind = true; // an older core does not know the kind: the numbers are a convenience
        }
      };
      const yesno: QuickPort["yesno"] = async (q) => {
        if (f?.yesno) return f.yesno(q);
        const decider = jev();
        if (!decider) return { fallback: "no_egress" };
        const r = await decider.yesno({ use: "monitor", state: q.state, question: q.question, ids: q.ids });
        return "fallback" in r ? { fallback: r.fallback } : { p: r.p };
      };
      // A read runs through the machine's own op runner (the same tool, principal, trust mode and approvals as the agent's app_op).
      // No fleet route carries an app op to a minion (pane_op_result rides snapshot / act only), so plans are for the main machine.
      type OpPanes = { appOp?: (req: Record<string, unknown>) => Promise<unknown> };
      const ops = (): OpPanes["appOp"] | undefined => { const c = localPanes() as unknown as OpPanes | null | undefined; return c?.appOp ? c.appOp.bind(c) : undefined; };
      const AGENT = "overlord";
      return {
        settings,
        canRead: async (job) => !!ops() && (await isSelf(job.node)),
        knownOp: async (_job, read) => {
          const appOp = ops();
          if (!appOp) return false;
          const list = await appOp({ action: "list", agentId: AGENT, app: read.app });
          return Array.isArray(list) && list.some((o) => (o as { name?: unknown })?.name === read.op);
        },
        read: async (_job, read) => {
          const appOp = ops();
          if (!appOp) return { ok: false, reason: "no_runner" };
          const ac = new AbortController();
          const timer = setTimeout(() => ac.abort(), 120_000);
          timer.unref?.();
          try {
            const a = (await appOp({ action: "call", agentId: AGENT, app: read.app, op: read.op, args: read.args, signal: ac.signal })) as { ok?: boolean; code?: string; tagged?: { data?: unknown } } | null;
            if (!a?.ok) return { ok: false, reason: String(a?.code ?? "op_failed") };
            let data = a.tagged?.data;
            if (typeof data === "string") { try { data = JSON.parse(data); } catch { /* a plain word stays a word */ } }
            return { ok: true, data };
          } catch (err) {
            return { ok: false, reason: String((err as { code?: unknown })?.code ?? "op_failed") };
          } finally { clearTimeout(timer); }
        },
        yesno,
        audit,
      };
    })();
    if (svc.takeWork) {
      const w = deps.work ?? {};
      const store = w.store ?? (deps.stateDir ? fileWorkStore(deps.stateDir) : memWorkStore());
      chatWork = new ChatWork({
        store,
        now: w.now ?? Date.now,
        setTimer: w.setTimer ?? ((fn, ms) => { const t = setTimeout(fn, Math.min(ms, 2_000_000_000)); t.unref?.(); return t; }),
        clearTimer: w.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout)),
        check: (job, prompt) => machineTurn(job.node, prompt, `work:${job.id}`),
        post: async (job, text) => { await assistRef?.postAgent?.(job.session_id, text); },
        finding: async (job, text) => { await svc.recordFinding?.({ mission_id: job.mission_id, task_id: job.task_id, text }); },
        missionActive: async (id) => {
          const got = await Promise.resolve(svc.getPlan?.(id)).catch(() => null);
          if (!got) return true;
          return !["done", "failed"].includes(String(got.mission.state)) && !got.mission.archived_at && !got.mission.archived;
        },
        cancelTask: async (job: WorkJob) => { await svc.cancelWorkTask?.(job.task_id, job.node); },
        onError,
        quick,
      });
      const cw = chatWork;
      void cw.load().catch(onError);
      disposers.push(() => cw.close());
      work = {
        async take(i) {
          const onSelf = !i.request.watch && (await isSelf(i.node));
          let head = 0;
          if (onSelf) { try { head = Number(((await port.call("ledger.head", {})) as { seq?: number } | undefined)?.seq) || 0; } catch { /* poll from the start */ } }
          const r = await svc.takeWork!({ mission_id: i.mission_id, node: i.node, machine_name: i.machine_name, request: i.request, ...(i.by ? { by: i.by } : {}) });
          let every_minutes: number | undefined;
          if (i.request.watch) {
            const job = await cw.add({ mission_id: i.mission_id, task_id: r.task_id, session_id: i.session_id, node: i.node, machine_name: i.machine_name, instruction: i.request.instruction, ...(i.request.steps ? { steps: i.request.steps } : {}), ...(i.request.report_when ? { report_when: i.request.report_when } : {}), ...(i.request.watch.every_minutes ? { every_minutes: i.request.watch.every_minutes } : {}), ...(i.request.watch.until ? { until: i.request.watch.until } : {}) });
            every_minutes = job.every_minutes;
          }
          let done: Promise<WorkDone> | undefined;
          if (!i.request.watch) {
            if (i.wait) {
              const ms = deps.work?.resultWaitMs ?? 600_000;
              done = new Promise<WorkDone>((resolve) => {
                const timer = setTimeout(() => { waiting.delete(r.task_id); resolve({ text: `${i.machine_name} did not answer in ${Math.round(ms / 60_000)} minutes.`, outcome: "timeout" }); }, ms);
                timer.unref?.();
                waiting.set(r.task_id, { label: i.machine_name, resolve, timer });
              });
            } else relaying.set(r.task_id, { label: i.machine_name, session_id: i.session_id });
            if (onSelf) watchSelf(r.task_id, head);
          }
          return { task_id: r.task_id, moved_to_running: r.was === "draft" || r.was === "planned", was: r.was, ...(every_minutes ? { every_minutes } : {}), ...(done ? { done } : {}) };
        },
        stop: (mission_id, node) => cw.stop(mission_id, node),
        status: (mission_id, node) => cw.status(mission_id, node),
        // A done/failed/judging or archived mission takes no new work (plan/work.ts takeWork refuses it): the chat offers none
        open: async (mission_id) => {
          const got = await Promise.resolve(svc.getPlan?.(mission_id)).catch(() => null);
          if (!got) return true;
          return !["done", "failed", "judging"].includes(String(got.mission.state)) && !got.mission.archived_at && !got.mission.archived;
        },
        // While a run of the mission still runs the helper hands nothing out ("Run 15 of <mission> is still running; stop it
        // first or wait"), and a request for a new run becomes the plan card in that mission's chat (owner approval), never a direct assign
        ...(svc.runBusy ? { busy: (mission_id: string) => svc.runBusy!(mission_id) } : {}),
        ...(svc.planRun ? { planRun: async (mission_id: string, by?: string) => (await svc.planRun!(mission_id, by)).said } : {}),
      };
      // The take_work tool's hand-off: one task per machine in one owner request (a clean-up step may follow), a plan card for a
      // mission's steps, nothing while a run still runs. It waits for the machine's answer and posts it in the chat.
      const handWork = work;
      const host: TakeWorkHost = async (session_id, ask) => {
        const no = (text: string): TakeWorkAnswer => ({ ok: false, text });
        const sid = chatKey(session_id);
        const turn: HandTurn | undefined = handTurns.get(sid)?.values().next().value;
        if (!turn) return no("I can hand work to another machine only while I am answering you in this chat.");
        const mission_id = turn.mission_id;
        if (!mission_id) return no("Pick a mission first: work for another machine is kept as a task of a mission.");
        if ((await Promise.resolve(handWork.open!(mission_id)).catch(() => true)) === false) return no("This mission is closed, so it takes no new work.");
        const machines = await Promise.resolve(talkMachines()).catch(() => []);
        const m = findMachine(machines, ask.machine);
        if (!m) return no(`No machine called ${ask.machine}.`);
        const label = friendlyMachineName(m.name, m.node);
        if (!m.online) return no(`${label} is offline.`);
        if (turn.handed.has(m.node) && !isCleanupStep(ask.instruction)) return no(`${label} already has ALL of its steps in one task; its answer is above. Do not hand it another step (only a clean-up step may still follow).`);
        try {
          const busy = await Promise.resolve(handWork.busy?.(mission_id) ?? null).catch(() => null);
          if (busy) {
            if (!turn.busySaid) await assistRef?.postAgent?.(sid, busy);
            turn.busySaid = true;
            return no(busy);
          }
          if (handWork.planRun && ask.steps?.length) {
            turn.planAsked ??= await handWork.planRun(mission_id, turn.by);
            return { ok: true, text: `Not handed to ${label}: the mission's steps run only as a new run after the owner approves its plan card. ${turn.planAsked}` };
          }
          const r = await handWork.take({ mission_id, session_id: sid, node: m.node, machine_name: label, request: { instruction: ask.instruction, ...(ask.steps ? { steps: ask.steps } : {}) }, ...(turn.by ? { by: turn.by } : {}), wait: true });
          turn.handed.add(m.node);
          const fin = await r.done!; // take() always waits for a job with wait and no watch
          const ok = fin.outcome === "done";
          const text = fin.text.trim() || (ok ? "Done." : "It stopped without an answer.");
          await assistRef?.postAgent?.(sid, applyNamePrefix(text, label, turn.by));
          return { ok, text };
        } catch (err) {
          return no(`I could not hand that to ${label}: ${(err as Error)?.message ?? err}`);
        }
      };
      takeWorkHost = host;
      disposers.push(() => { if (takeWorkHost === host) takeWorkHost = null; });
    }
    // The step lines of Agent Chat ("verbose"): the turn's tool events, approvals and steers, per chat.
    const stepFeed = createStepFeed();
    if (deps.approvals?.subscribe) disposers.push(deps.approvals.subscribe((n) => stepFeed.notice(n)));
    const stepControl = deps.control
      ? { ...deps.control, ...(deps.control.steer ? { steer: async (session_id: string, text: string, by: string) => { const r = await deps.control!.steer!(session_id, text, by); if (r === "steer") stepFeed.steer(chatKey(session_id), text); return r; } } : {}) }
      : undefined;
    const paneRoute = createPaneRouter({ local: localPanes, isSelf, remote: remotePane });
    // Which chat asked the helper for each pane action that waits on an approval
    const helperAsks = deps.approvals?.subscribe ? createHelperAsks(deps.approvals) : null;
    if (helperAsks) disposers.push(helperAsks.stop);
    const baseAssist = createAssist({
      ...(work ? { work } : {}),
      // A bare Stop typed in a mission's chat ends the mission (running or blocked) instead of going to the machine's model
      ...(svc.stopIfOpen ? { stopMission: async (mission_id: string, by: string) => (await svc.stopIfOpen!(mission_id, by))?.said ?? null } : {}),
      // "retry" / "skip" in a mission's chat answer its waiting step (the chat steer path); the helper there is named by
      // the mission and reads only the mission machine's tab; the Overlord chat never talks for a live mission
      ...(svc.missionAct ? { missionAct: (mission_id: string, words: string, by: string) => svc.missionAct!(mission_id, words, by) } : {}),
      ...(svc.missionName ? { missionName: (mission_id: string) => svc.missionName!(mission_id) } : {}),
      ...(svc.missionMachine ? { missionMachine: (mission_id: string) => svc.missionMachine!(mission_id) } : {}),
      ...(svc.liveMissions ? { liveMissions: () => svc.liveMissions!() } : {}),
      // Talk to = Overlord + one entry per open mission + one per OTHER machine (this node's own machine is the Overlord)
      ...(svc.openMissions ? { openMissions: () => svc.openMissions!() } : {}),
      // the own ids are learned once (isSelf asks fleet.status + core.hello); later polls answer from them
      isOwnMachine: (node: string) => (selfIds.size > 1 ? selfIds.has(node) : isSelf(node)),
      ...(stepControl ? { control: stepControl } : {}),
      ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
      machines: talkMachines,
      machineTurn,
      // This node's own machine as talkMachines lists it, so an explore / "use source code" request sent to the chat helper or the
      // Mission agent reaches exploreChat and the source reader below (it is listed only while this machine has an agent: runTurn)
      mainNode: async () => {
        if (!runTurn) return undefined;
        await isSelf("");
        return [...selfIds].find((id) => id !== "overlord");
      },
      // "explore this app" for the main machine's own agent is run by Kheira in code: the safe exploring session starts first
      exploreChat: async ({ node, text, session_id, canvas }) => {
        if (!(await isSelf(node)) || !runTurn) return null;
        const session = nodeExploreSession();
        if (!session) return "This machine cannot explore an app right now (its learning service is not running), so I did not start.";
        let canvasPane: string | undefined;
        for (const c of canvas) if (await isSelf(c.node)) { canvasPane = c.pane_id; break; }
        return overlordExploreChat({
          session,
          runTurn: async ({ session_id: sid, ...req }) => runTurn({ ...req, prompt: withPlainRule(req.prompt, sid) } as never),
          // A stop (chat "stop", Watch/Learn's Stop) cancels the running agent turn, the same way /stop does
          ...(deps.control?.cancel ? { cancel: async (session_id: string) => void (await deps.control!.cancel!(session_id)) } : {}),
          skillText: () => exploreSkillText(deps.stateDir ? resolveAuxStateDir(deps.stateDir) : undefined),
        })({ text, session_id, ...(canvasPane ? { canvasPane } : {}) });
      },
      missionBrief,
      paneAct: async (op, from) =>
        helperAsks
          ? helperAsks.during({ node: (await isSelf(op.node)) ? undefined : op.node, pane_id: op.pane_id }, from.mission_id, () => paneRoute(op))
          : paneRoute(op),
      browserStatus: deps.browserStatus ?? getRegisteredBrowserStatus,
      ...(deps.browserTabs ? { browserTabs: async () => deps.browserTabs!().map((t) => ({ ...t, node: "overlord" })) } : {}),
      ...(runTurn
        ? {
            runTurn: async (prompt: string, opts: AssistTurnOptions) => {
              noteChatMachine(opts.session_id, opts.machine);
              const turn = !opts.session_id.endsWith("~btw") ? deps.ownerTurns?.begin(opts.profile || ASSIST_PROFILE) : undefined;
              try {
                const out = await runTurn({ mission_id: `assist:${opts.session_id}`, prompt, attempt: 1, ...opts });
                const reports = turn?.reports.length ? [...turn.reports] : undefined;
                return {
                  text: out.text,
                  ...(out.stop_reason !== undefined ? { stop_reason: out.stop_reason } : {}),
                  ...(reports ? { reports } : {}),
                };
              } finally {
                turn?.end();
              }
            },
          }
        : {}),
    });
    // Which chats are marked "working" and since when (assist.ts keeps that flag private). A turn that ran past the limit has
    // nothing running behind it; clearing takes the mark off (the late answer, if it ever comes, still lands in the history).
    const chatTurns = new Map<string, Map<symbol, number>>();
    const clearedChats = new Set<string>();
    const sidOf = (screen: Parameters<typeof baseAssist.history>[0], mission?: string, session?: string): Promise<string> =>
      (baseAssist.currentSessionId as (s: typeof screen, m?: string, e?: string) => Promise<string>)(screen, mission, session).catch(() => "");
    const assist: typeof baseAssist = {
      ...baseAssist,
      async ask(input) {
        const sid = await sidOf(input.screen, input.mission_id, input.session_id);
        const token = Symbol("turn");
        if (sid) {
          clearedChats.delete(sid);
          if (!chatTurns.has(sid)) chatTurns.set(sid, new Map());
          chatTurns.get(sid)!.set(token, (deps.work?.now ?? Date.now)());
          if (!handTurns.has(sid)) handTurns.set(sid, new Map());
          handTurns.get(sid)!.set(token, { ...(input.mission_id ? { mission_id: input.mission_id } : {}), ...(input.by ? { by: input.by } : {}), handed: new Set() });
        }
        // The turn's tool events become step lines of this chat while it runs
        if (sid) stepFeed.begin(sid);
        const unwatch = sid ? observeChatEvents(sid, stepFeed.observer(sid)) : undefined;
        let ended = false;
        try {
          const out = await baseAssist.ask(input);
          unwatch?.();
          ended = true;
          const steps = sid ? stepFeed.end(sid) : [];
          return steps.length ? { ...out, steps } : out;
        } finally {
          unwatch?.();
          if (sid && !ended) stepFeed.end(sid);
          const asked = handTurns.get(sid);
          if (asked?.delete(token) && asked.size === 0) handTurns.delete(sid);
          const turns = chatTurns.get(sid);
          if (turns) {
            turns.delete(token);
            if (turns.size === 0) chatTurns.delete(sid);
          }
        }
      },
      async history(screen, mission, session) {
        const list = await baseAssist.history(screen, mission, session);
        const sid = await sidOf(screen, mission, session);
        return sid ? stepFeed.attach(sid, list) : list;
      },
      async steps(screen, mission, session) {
        const sid = await sidOf(screen, mission, session);
        return sid ? stepFeed.live(sid) : [];
      },
      async working(screen, mission, session) {
        const on = (await baseAssist.working?.(screen, mission, session)) ?? false;
        return on && !clearedChats.has(await sidOf(screen, mission, session));
      },
    };
    disposers.push(setCleanupStore("chats", {
      working: () => [...chatTurns].filter(([sid]) => !clearedChats.has(sid)).map(([chat_id, t]) => ({ chat_id, since_ms: Math.min(...t.values()) })),
      clear: (chat_id) => { chatTurns.delete(chat_id); clearedChats.add(chat_id); },
    }));
    assistRef = assist;
    // A pane approval names no mission: it is the mission's whose current run works on that machine, unless the chat
    // helper asked for it: then it stays in the chat that asked
    const missionOfApproval = (a: { request_id: string; node?: string }) => {
      const run = svc.missionOnNode?.(a.node);
      return run && (helperAsks?.chatOf(a.request_id) ?? run);
    };
    // A mission's lines in Agent Chat are named '<machine> · run <n>' (never "Chat agent")
    const missionLineNames = svc.missionLineNames ? (id: string) => svc.missionLineNames!(id) : undefined;
    return (req, res) => handleAssist({ assist, owner, ...(deps.approvals ? { approvals: deps.approvals } : {}), missionOfApproval, ...(missionLineNames ? { missionLineNames } : {}), ...(deps.missionFeed ? { missionFeed: deps.missionFeed } : {}), selectedMission: () => (deps.router as { selection?: { get(): { id: string; name: string } | null } } | undefined)?.selection?.get() ?? null }, req, res);
  });

  mount("team", () => {
    if (!team) throw new Error("team service unavailable");
    return (req, res) => handleTeam({ team }, req, res);
  });

  // ONE terminal.out subscription serves the terminal and the owner's Open app answers (open_app_result), told apart by payload.
  let terminalOut: ((d: FleetDelivery) => void) | null = null;
  let openAppOut: ((d: FleetDelivery) => void) | null = null;
  // pane actions of Agent Chat on a minion's pane: answers carry pane_op_result, told apart like open_app_result
  disposers.push(port.subscribe(["terminal.out"], (d) => {
    const po = d.envelope.payload as { request_id?: unknown; pane_op_result?: PaneOpResult; approval_notice?: ApprovalNoticeIn } | null;
    // The minion's pane action waits on an approval (or it ended): Agent Chat lists it with the node the decision goes to.
    if (po?.approval_notice !== undefined) {
      const w = typeof po.request_id === "string" ? paneOpPending.get(po.request_id) : undefined;
      const n = po.approval_notice;
      if (w && (!d.from || d.from === w.node) && deps.approvals && n && typeof n.request_id === "string") {
        deps.approvals.notice({ ...n, node: w.node });
        if (n.state === "pending") w.extend(Math.max(paneTimeoutMs, Number(n.wait_ms) || 0) + 10_000);
      }
      return;
    }
    if (agentTurn.onOut(d.envelope.payload, d.from)) return;
    if ((po as { skills_result?: unknown } | null)?.skills_result !== undefined) { // R112d
      skillsRemote.onOut(d.envelope.payload, d.from || d.envelope.sender);
      return;
    }
    if ((po as { cleanup_result?: unknown } | null)?.cleanup_result !== undefined) { // R111: missions.ts takes the minion's clean-up answers (cleanup_hook.ts)
      cleanupOutHook()?.(d.envelope.payload, d.from || d.envelope.sender);
      return;
    }
    if (po?.pane_op_result !== undefined) {
      const w = typeof po.request_id === "string" ? paneOpPending.get(po.request_id) : undefined;
      if (w && (!d.from || d.from === w.node)) { paneOpPending.delete(po.request_id as string); w.resolve(po.pane_op_result); }
      return;
    }
    const hasOpenAnswer = (d.envelope.payload as { open_app_result?: unknown } | null)?.open_app_result !== undefined;
    (hasOpenAnswer ? openAppOut : terminalOut)?.(d);
  }));

  mount("terminal", () => {
    let self = "";
    void Promise.resolve(port.call("core.hello", {})).then((h) => { self = String((h as { node_id?: string } | undefined)?.node_id ?? ""); }).catch(() => {});
    const terminal = createTerminalService({
      append: (events) => deps.append(events as never),
      sendRun: (node, msg) => port.call("fleet.send", { kind: "terminal.run", to: node, payload: msg }),
      localRun: async (msg) => {
        const out = await port.call("term.run", { ...msg, agent: "overlord" });
        if (out && typeof out === "object") terminal.onOut({ ...(out as object), request_id: msg.request_id } as never);
        return out;
      },
      get selfNode() { return self || undefined; },
      isKnownNode: async (node) => {
        const st = ((await deps.fleetStatus()) ?? {}) as { nodes?: Array<{ node_id?: string; state?: string }> };
        return (st.nodes ?? []).some((n) => n.node_id === node && n.state !== "revoked");
      },
      emit: (ev) => deps.publish?.({ event: "terminal", ...ev }),
    } as never);
    terminalOut = (d) => {
      try { terminal.onOut({ ...(d.envelope.payload as object) } as never); } catch (err) { onError(err); }
    };
    // The agents' tool calls of this machine, from the ledger the runtime already writes; Approve/Deny from the
    // terminal is the very decide() Agent Chat uses (deps.approvals), so there is one approval, not two.
    const feed = createToolFeed({
      read: (p) => Promise.resolve(port.call("ledger.read", p)) as never,
      ...(deps.approvals ? { decide: (id: string, d: "approve" | "deny") => deps.approvals!.decide(id, d) } : {}),
      node: () => self || "overlord",
      // mission task turns carry a generated session id: the node's context meter learns session -> mission (context_usage)
      missionOf: observeMissionSessions((deps.contextMeter as never) ?? nodeContextMeter()),
      emit: (ev) => deps.publish?.({ event: "terminal", request_id: ev.request_id, state: ev.state as TerminalState }),
    });
    disposers.push(feed.start());
    return (req, res) => handleTerminal({ terminal, owner, feed }, req, res);
  });

  // Owner "Open app...": the request rides fleet kind terminal.run ({request_id, open_app|close_app}) because
  // the core's fleet kinds are a closed set; the minion (wire_ui_minion.ts) answers terminal.out {request_id, open_app_result}.
  mount("open-app", () => {
    const pending = new Map<string, { node: string; resolve: (a: MinionAnswer) => void }>();
    openAppOut = (d) => {
      const p = d.envelope.payload as { request_id?: unknown; open_app_result?: MinionAnswer } | null;
      if (!p || typeof p.request_id !== "string" || !p.open_app_result) return;
      const w = pending.get(p.request_id);
      if (!w || (d.from && d.from !== w.node)) return; // only the machine that was asked can answer
      pending.delete(p.request_id);
      w.resolve(p.open_app_result);
    };
    disposers.push(() => { for (const w of pending.values()) w.resolve({ error: { code: "E_UNAVAILABLE", message: "the overlord is shutting down" } }); pending.clear(); });
    const timeoutMs = deps.openAppTimeoutMs ?? 30_000;
    const missions = deps.router as { listMissions?: () => Promise<Array<{ mission_id: string; apps?: unknown[] }>> | Array<{ mission_id: string; apps?: unknown[] }> } | undefined;
    // The main machine's own pane: the same handler a minion runs (validation, stamp, error text), answering in-process.
    const localWaiters = new Map<string, (a: MinionAnswer) => void>();
    const localMinion = createOpenAppMinion({
      panes: () => (typeof deps.localPanes === "function" ? deps.localPanes() : deps.localPanes),
      agent: async () => "overlord",
      ...(deps.localDesktop ? { desktop: deps.localDesktop } : {}),
      send: async (_kind, payload) => {
        const p = payload as { request_id: string; open_app_result: MinionAnswer };
        localWaiters.get(p.request_id)?.(p.open_app_result);
        localWaiters.delete(p.request_id);
      },
      onError,
    });
    const hasLocalPanes = (): boolean => !!(typeof deps.localPanes === "function" ? deps.localPanes() : deps.localPanes);
    const askInProcess = (requestId: string, msg: { open_app?: unknown; close_app?: unknown }): Promise<MinionAnswer> => new Promise<MinionAnswer>((resolve, reject) => {
      const timer = setTimeout(() => { localWaiters.delete(requestId); reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
      timer.unref?.();
      localWaiters.set(requestId, (a) => { clearTimeout(timer); resolve(a); });
      const payload = { request_id: requestId, ...msg };
      localMinion.handle(payload).catch((err) => { clearTimeout(timer); localWaiters.delete(requestId); reject(err instanceof Error ? err : new Error(String(err))); });
    });
    const openApp = createOpenApp({
      ...(hasLocalPanes() ? { askLocal: askInProcess } : {}),
      // The main machine starts a desktop app in-process too (the same handler a minion runs); no desktop -> its plain "Windows only" answer
      ...(deps.localDesktop ? { askLocalDesktop: askInProcess } : {}),
      prototypeOpen: deps.prototypeOpen ?? process.env.TRELLIS_PROTOTYPE_OPEN === "1",
      permits: createPermitStore(deps.stateDir ? path.join(deps.stateDir, "open-app-permits.json") : undefined),
      machine: async (nodeId) => {
        const st = ((await deps.fleetStatus()) ?? {}) as { node_id?: string; host?: string; nodes?: Array<{ node_id?: string; role?: string; state?: string; host?: string; name?: string }>; health?: Array<{ node_id?: string; state?: string }> };
        // the overlord's own id: fleet.status top level (what GET /machines lists as the overlord row), else core.hello
        // GET /machines (ops/machines.ts) names the overlord row "overlord" when fleet.status has no node_id, and the real core answers none
        // there, so the picker sends that literal; core.hello's own id counts too.
        const selves = new Set<string>(["overlord"]);
        if (typeof st.node_id === "string" && st.node_id) selves.add(st.node_id);
        const hello = (await Promise.resolve(port.call("core.hello", {})).catch(() => undefined)) as { node_id?: string } | undefined;
        if (typeof hello?.node_id === "string" && hello.node_id) selves.add(hello.node_id);
        const n = (st.nodes ?? []).find((x) => x.node_id === nodeId && x.state !== "revoked");
        // The answer carries the REAL id (fleet.status node_id, else core.hello's): the Operation page embeds the canvas pane under it,
        // and the core's live service stamps local panes with that id, never with the picker's "overlord" literal.
        const real = (typeof st.node_id === "string" && st.node_id) || (typeof hello?.node_id === "string" && hello.node_id) || nodeId;
        if (!n?.node_id && selves.has(nodeId) || n?.role === "overlord") return { node_id: real, name: st.host || n?.host || nodeId, online: true, overlord: true };
        if (!n) return null;
        const down = (st.health ?? []).some((h) => h.node_id === nodeId && h.state === "unhealthy");
        return { node_id: nodeId, name: n.host || n.name || nodeId, online: n.state === "active" && !down };
      },
      missionApps: async (id) => {
        const m = ((await missions?.listMissions?.()) ?? []).find((x) => x.mission_id === id);
        if (!m) return null;
        return (m.apps ?? []).flatMap((a) => {
          const raw = typeof a === "string" ? a : a && typeof a === "object" ? String((a as { origin?: unknown; url?: unknown; command?: unknown; name?: unknown }).origin ?? (a as { url?: unknown }).url ?? (a as { name?: unknown }).name ?? "") : "";
          return validateAppUrl(raw).ok ? [raw] : [];
        });
      },
      append: (events) => deps.append(events as never),
      ask: (node, requestId, msg) => new Promise<MinionAnswer>((resolve, reject) => {
        const timer = setTimeout(() => { pending.delete(requestId); reject(new Error(`no answer in ${Math.round(timeoutMs / 1000)} s`)); }, timeoutMs);
        timer.unref?.();
        pending.set(requestId, { node, resolve: (a) => { clearTimeout(timer); resolve(a); } });
        port.call("fleet.send", { kind: "terminal.run", to: node, payload: openAppCarrier(requestId, msg) }).catch((err) => {
          clearTimeout(timer);
          pending.delete(requestId);
          reject(err instanceof Error ? err : new Error(String(err)));
        });
      }),
    });
    return (req, res) => handleOpenApp({ openApp, owner }, req, res);
  });

  // What each canvas slot shows is stored here, on the main machine; every screen polls it. Agents' live panes
  // (chat helper, task agents) join the pickers; an agent that opens or shows a pane in a slot writes the selected mission's slot.
  mount("canvas-state", () => {
    let selfNode = "";
    const resolveSelf = async (): Promise<string> => {
      if (selfNode) return selfNode;
      const hello = (await Promise.resolve(port.call("core.hello", {})).catch(() => undefined)) as { node_id?: string } | undefined;
      selfNode = typeof hello?.node_id === "string" ? hello.node_id : "";
      return selfNode;
    };
    const state = oneCanvasState(createCanvasState({
      ...(deps.stateDir ? { file: path.join(deps.stateDir, "canvas-state.json") } : {}),
      ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
      livePanes: async (): Promise<CanvasPaneRow[]> => {
        const ctl = localPanes() as unknown as { list?: () => Array<Record<string, unknown>> } | null | undefined;
        if (!ctl?.list) return [];
        const node = (await resolveSelf()) || "overlord";
        return dedupePanesById(ctl.list().flatMap((p) => {
          const pane_id = typeof p.pane_id === "string" ? p.pane_id : "";
          if (!pane_id) return [];
          const app = typeof p.app === "string" ? p.app : "";
          return [{
            pane_id, node_id: node, app, origin: app, url: typeof p.url === "string" ? p.url : app,
            title: typeof p.title === "string" && p.title ? p.title : app,
            source: typeof p.source === "string" ? p.source : "mission_task",
            ...(typeof p.agent_id === "string" ? { agent_id: p.agent_id } : {}),
            ...(typeof p.opened_by === "string" && p.opened_by ? { opened_by: p.opened_by } : {}),
            ...(typeof p.opened_at === "string" && p.opened_at ? { opened_at: p.opened_at } : {}),
            ...(typeof p.active_at === "string" && p.active_at ? { active_at: p.active_at } : {}),
            ...(typeof p.mission_id === "string" && p.mission_id ? { mission_id: p.mission_id } : {}),
            ...(typeof p.mission_name === "string" && p.mission_name ? { mission_name: p.mission_name } : {}),
            // An attached tab's add-on version (the canvas says when it is older) and the session using a pane (picker label)
            ...(typeof p.ext_version === "string" && p.ext_version ? { ext_version: p.ext_version } : {}),
            ...(typeof p.ext_browser === "string" && p.ext_browser ? { ext_browser: p.ext_browser } : {}),
            ...(typeof p.session_name === "string" && p.session_name ? { session_name: p.session_name } : {}),
            ...(p.nav_error ? { nav_error: p.nav_error } : {}),
          } as CanvasPaneRow];
        }));
      },
    }));
    disposers.push(onPaneCanvas((e) => {
      const sel = (deps.router as { selection?: { get(): { id: string } | null } } | undefined)?.selection?.get();
      if (!sel?.id) return;
      // An agent that names the old second canvas gets the one canvas. it is the agent's move, so the
      // owner's own pick holds (agentUsesPane, not setSlot, which is the owner's pick)
      void resolveSelf().then((node) => state.agentUsesPane(sel.id, `${node || "overlord"}\0${e.pane_id}`)).catch(onError);
    }));
    // The pane an agent acts in (a step's own pane, an owner's attached tab it works in, a step on another machine) goes on the
    // Main canvas of the step's mission (Agent Chat's helper: the mission the page shows, or No mission). the owner's own
    // pick holds until the owner changes it; picking the agent's pane makes it follow again (state.agentUsesPane).
    disposers.push(onPaneUse((e) => {
      const sel = (deps.router as { selection?: { get(): { id: string } | null } } | undefined)?.selection?.get();
      const mission = e.mission_id || sel?.id || NO_MISSION_CANVAS_ID;
      void resolveSelf().then((node) => state.agentUsesPane(mission, `${e.node_id || node || "overlord"}\0${e.pane_id}`)).catch(onError);
    }));
    // The clean-up finder reads the slots and window rows from here (cleanup_hook.ts); a slot or row of a window that is gone is a dead reference
    disposers.push(setCleanupStore("canvas", {
      slots: () => state.slotRefs().map((s) => ({ id: `${s.mission_id}/${s.slot}`, mission_id: s.mission_id, slot: s.slot, node_id: s.node_id, pane_id: s.pane_id })),
      rows: () => state.rowRefs().map((r) => ({ id: `${r.mission_id}\0${r.key}`, mission_id: r.mission_id, node_id: r.node_id, pane_id: r.pane_id, ...(r.title ? { title: r.title } : {}) })),
      clearSlot: async (id) => {
        const at = id.lastIndexOf("/");
        await state.clearSlot(id.slice(0, at), id.slice(at + 1) === "second" ? "second" : "main");
      },
      clearRow: async (id) => {
        const at = id.indexOf("\0");
        await state.removeOwnerPane(id.slice(0, at), id.slice(at + 1));
      },
    }));
    return (req, res) => handleCanvasState({ state, owner }, req, res);
  });

  // This machine's fast path settings (mode off / shadow / on, readings, daily cap). A minion keeps its own fast.json.
  mount("fast", () => {
    if (!deps.stateDir) return async () => false;
    const file = path.join(deps.stateDir, FAST_SETTINGS_FILE);
    const read = (): FastSettingsView => {
      let j: Record<string, unknown> = {};
      try { j = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>; } catch { /* defaults */ }
      return {
        mode: j["mode"] === "shadow" || j["mode"] === "on" ? j["mode"] : "off",
        readings: j["readings"] === "reduced" ? "reduced" : "off",
        daily_cap_usd: typeof j["daily_cap_usd"] === "number" && Number.isFinite(j["daily_cap_usd"]) && j["daily_cap_usd"] > 0 ? j["daily_cap_usd"] : 0.5,
      };
    };
    return (req, res) => handleFast({
      owner,
      read,
      write: (next) => {
        let j: Record<string, unknown> = {};
        try { j = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>; } catch { /* a new file */ }
        atomicWriteJsonSync(file, { ...j, ...next });
        fastReader = undefined;
      },
      agreement: () => readShadowCounts(path.join(resolveAuxStateDir(deps.stateDir), FAST_SHADOW_FILE)),
      ...(fastModel ? { model: () => fastModel?.() } : { model: () => undefined }),
      today: () => readFastToday(path.join(deps.stateDir!, FAST_TODAY_FILE)),
      audit: (kind, payload) => deps.append([{ kind, payload }]),
    }, req, res);
  });

  mount("restart", () => createRestartHttpHandler({ coreCall: (m, params) => port.call(m, params), role: "overlord" }));

  // The chat's destructive words (mission/src/assist/chat_actions.ts) act through the same
  // mission service the menu's buttons call (routes.ts archive / unarchive / delete / cleanup / delete-archived) and the same core call
  // POST /ops/restart makes (node.restart {target: "aux", node}). Only the confirm card's red button reaches these.
  const chatHost = chatActionHostOf({ router: deps.router, fleetStatus: deps.fleetStatus, coreCall: (m, params) => port.call(m, params) });
  setChatActionHost(chatHost);
  disposers.push(() => clearChatActionHost(chatHost));

  const dispose: Disposer = async () => { for (const d of disposers.splice(0)) d(); };
  return Object.assign(dispose, {
    askSkills: skillsRemote.ask,
    ...(skillSync ? { skillSync } : {}),
    async http(req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> {
      const p = new URL(req.url ?? "/", "http://x").pathname;
      if (!p.startsWith("/mission/api/") && p !== "/ops/restart") return false;
      for (const h of handlers) if (await h(req, res)) return true;
      return false;
    },
  }) as UiOverlordHandle;
}
