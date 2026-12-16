// Minion wiring of the spec 015 UI flow (design decision 7): terminal.run reaches the terminal handler, which
// calls the node's own core term.run and answers the overlord with terminal.out. Reached from fleet.ts startFleet
// (minion branch) next to wireTailMinion.
import { withPlainRule } from "../../mission/src/chat/plain_reply.ts";
import { createExploreChat, matchExplore, splitCanvasHint, type ExplorePaneRow, type ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { createChatExploreStops, isExploreStop, stopExploringTurn, STOPPED_EXPLORING } from "../../mission/src/assist/explore_chat_stop.ts";
import { exploreSkillText, nodeExploreSession, nodeSourceHost } from "./wire_learn.ts";
import { createNodeSourceChat, type NodeSourceChat } from "./wire_source_chat.ts";
import { handleLearnReviewHttp } from "../../mission/src/assist/learn_review.ts";
import { createFindingsFeed, createTaskContext, machineWork, TASK_CONTEXT_HEAD, withTaskContext, type WorkLine, type WorkRecorder, type WorkTask } from "../../mission/src/chat/task_context.ts";
import { createStepFeed, chatKey } from "../../mission/src/assist/steps.ts";
import { ChatDropped, createChatQueue, droppedLine, NOT_SENT_NEW_CHAT, NOT_SENT_STOPPED, waitingLine } from "../../mission/src/assist/turn_queue.ts";
import type { ChatStep } from "../../mission/src/assist/steps.ts";
import { observeMissionSessions } from "../../mission/src/terminal/sessions.ts";
import { createToolFeed } from "../../mission/src/terminal/toolfeed.ts";
import { createTerminalHandler, type TerminalOutPayload } from "../../fleet/src/minion/terminal.ts";
import fs from "node:fs";
import os from "node:os";
import { atomicWriteJsonSync, CoreError } from "@trellis/aux-sdk";
import { createOpenAppMinion, startDesktopApp, isDesktopPaneId, DESKTOP_CLOSE_MESSAGE, type OpenAppDesktop, type OpenAppMinion, type OpenAppPanes } from "../../mission/src/openapp/minion.ts";
import { nodeDesktop } from "./panes.ts";
import type { ChatMessage, JoinInfo, MinionChat, MinionTask } from "../../mission/src/minionui/index.ts";
import { createMinionAgentsHttp, steerLocal } from "../../mission/src/chat/minion_agents.ts";
import { loadAuxToml, type AuxToml } from "./config.ts";
import type { FleetCorePort } from "./fleet.ts";
import { evidenceNote, type ChatApprovals } from "../../mission/src/assist/index.ts";
import { answerByWords, approvalsForChat, approvalsOfMission } from "../../mission/src/assist/api.ts";
import { approvalWordOf } from "../../mission/src/assist/mission_words.ts";
import { pageActionOf } from "../../mission/src/assist/chat_actions.ts";
import { createMinionChatCommand } from "../../mission/src/minionui/command.ts";
import { missionChatRecord, type LedgerRow, type MissionLedger } from "../../mission/src/minionui/ui.ts";
import { extUpdateMessage, getRegisteredBrowserStatus, nodeHolds, type ExtStatusSummary } from "../../mission/src/browserext/index.ts";
import { chatSessionKey } from "../../mission/src/browserext/holds.ts";
import type { OwnerTurns } from "../../pane/src/index.ts";
import { reportLines } from "./agent_control.ts";
import { loadMinionPagesConfig, startMinionPages, type MinionPagesHandle, type MinionPaneHost, type MinionPaneRow } from "./minion_pages.ts";
import { createCanvasRoutes, SocketCoreBridge, type CoreBridge } from "../../canvas/src/server/index.ts";
import { validateAppUrl } from "../../mission/src/openapp/url.ts";
import { InputForwarder, type InputBatch, type HumanPaneAction } from "../../pane/src/live/index.ts";
import type { LeaseRequest } from "../../pane/src/index.ts";
import type { AuxTurns, TurnEvent } from "./wire_turns.ts";
import { nodeContextMeter, type ContextMeterPort } from "../../mission/src/web/context_meter.ts";
import type { Disposer } from "./wire_trust_minion.ts";
import { cleanReply } from "../../agent-runtime/src/reply_clean.ts";
import { applyNamePrefix, readAgentName } from "../../agent-runtime/src/default_rules.ts";
import { createAgentTurnMinion } from "./minion_chat.ts";
import { createPaneOpMinion, type PaneOpPanes } from "./pane_route.ts";
import { cleanupMinionHook } from "./cleanup_hook.ts";
import { isCleanupOp } from "../../mission/src/cleanup/remote.ts";
import { nodeBrowserExt } from "./browser_ext.ts";
import { createSkillsMinion, isSkillsOp, type SkillsCard } from "../../mission/src/plan/skills_remote.ts";
import { nodeSkillShare, setNodeSkillShare } from "../../mission/src/plan/skills_sync.ts";
import { createNodeSkillShare } from "./wire_changes_minion.ts";
import { nodeLearnSkillCard } from "./wire_learn.ts";
import { createModelsCatalog, egressModelsGet, type ModelsGet } from "./models_catalog.ts";
import { createIsolationController } from "../../mission/src/welcome/index.ts";
import { PROVIDER_PRESETS } from "../../mission/src/welcome/providers.ts";
import { createRestartHttpHandler } from "./restart.ts";
import { createFastDecider, createFastSettingsReader, FAST_SETTINGS_FILE, FAST_TODAY_FILE } from "../../agent-runtime/src/fast.ts";
import { makeCoreFetch } from "../../agent-runtime/src/fetch.ts";
import { createCandidateSource, createFastRoute, createRouteFast, type FastRoute } from "./fast_route.ts";
import { agentControlOf, observeSessionEvents } from "./wire_turns.ts";
import { sharedSkillsDir } from "./skills_home.ts";
import { resolveAuxStateDir } from "./memory.ts";
import path from "node:path";


/**
 * This minion's "use source code <folder>" (aux-node/src/wire_source_chat.ts). One per node, shared by the overlord's chat turns
 * (exploringTurn) and this machine's own page chat (askInner). The overlord collects what is saved here on its next sharing round.
 */
let minionSource: NodeSourceChat | null = null;
/** SRC-5: where this minion's source run writes its source_* ledger events; set by wireUiMinion (its core port). */
let minionSourceAudit: ((kind: string, payload: Record<string, unknown>) => unknown) | null = null;
export function minionSourceChat(): NodeSourceChat {
  return (minionSource ??= createNodeSourceChat({
    host: nodeSourceHost,
    share: async () => ({ machines: 0, later: true }),
    audit: (kind, payload) => minionSourceAudit?.(kind, payload),
  }));
}

export interface UiMinionDeps {
  port: FleetCorePort;
  /** The node's default agent (fleet.ts defaultAgent: `[fleet] agent`, else the first local agent). */
  agent: () => Promise<string | undefined>;
  onError: (err: unknown) => void;
  /** The node's A10 pane controller (the one mission tasks open their app on). Owner "Open app..." needs it; without it
   * The minion answers "no browser pane controller". */
  panes?: (() => OpenAppPanes | null | undefined) | OpenAppPanes | null;
  /** This node's Windows desktop (default: panes.ts nodeDesktop). Tests pass a fake. */
  desktop?: () => OpenAppDesktop | null | undefined;
  /** This node's chat approvals: a pane action the overlord's Agent Chat asked for forwards its notices there. */
  approvals?: Pick<ChatApprovals, "subscribe">;
  /** One turn of this machine's own agent for Agent Chat on the overlord (keeps its session). Absent: the machine answers that it cannot. */
  chatTurn?: (req: { agent: string; prompt: string; session_id: string }) => Promise<string>;
  /** Cancels that chat turn (a stop of the exploring it runs); absent = the turn ends by itself. */
  chatCancel?: (req: { agent: string; session_id: string }) => Promise<unknown>;
  /** The short, fresh note of this machine's mission work (mission/src/chat/task_context.ts), built again for every chat turn; it goes in front of the owner's words. */
  taskContext?: () => Promise<string>;
  /** Where fast.json, fast-shadow.json and the skills folder are (default: this node's aux state dir; a missing fast.json means off). */
  stateDir?: string;
  /** This machine's learned skills of an app, for the planner (tests; default: this node's learning service). */
  skillCard?: (app: string) => Promise<SkillsCard["skills"]>;
  /** Aux config dir, for the skills.share switch (default: this node's), and this machine's name on what it shares (default: the host name). */
  configDir?: string;
  auxToml?: AuxToml;
  machineName?: string;
  /** The core socket the JEV call goes out through (default TRELLIS_CORE_SOCKET). */
  coreEndpoint?: string;
  /** tests. settings replaces fast.json; decider replaces the JEV client. */
  fast?: { settings: () => { mode: "off" | "shadow" | "on" }; decider?: Pick<ReturnType<typeof createFastDecider>, "choose" | "yesno"> };
}

/** The node's attached browser tabs are panes for the overlord's list/screenshot even when the node has no CDP controller;
 * with one, its list already carries them and only the picture of an extension tab (extShot) is added. */
function withExtTabs(base: PaneOpPanes | null | undefined): PaneOpPanes | null | undefined {
  const ext = nodeBrowserExt();
  if (!ext) return base;
  const eff = base ?? (ext.panes<object>(null) as PaneOpPanes);
  return new Proxy(eff, {
    get(t, p) {
      if (p === "extShot") return (id: string) => ext.shot(id);
      const v = Reflect.get(t, p, t);
      return typeof v === "function" ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    },
  });
}

// ---- one JEV watch per node, for every owner chat turn this machine runs -------------------------

/** The watchers of the chat turns the minion page runs straight on the node's turn runner (they carry no wire_turns.ts onEvent of their own). */
const chatObservers = new Map<string, Set<(ev: TurnEvent) => void>>();

/** The onEvent of a page chat turn: it feeds whoever watches that session (the fast route's observe). Undefined when nobody watches. */
function chatOnEvent(session_id: string): ((ev: TurnEvent) => void) | undefined {
  const set = chatObservers.get(session_id);
  if (!set || set.size === 0) return undefined;
  return (ev) => {
    for (const cb of [...set]) {
      try {
        cb(ev);
      } catch {
        /* an observer never breaks the turn */
      }
    }
  };
}

export interface MinionFastRouteOpts {
  stateDir?: string;
  coreEndpoint?: string;
  /** Audit (the core's `fast_decision` kind). */
  append: (kind: string, payload: Record<string, unknown>) => unknown | Promise<unknown>;
  agent: () => Promise<string | undefined>;
  /** The panes open on this machine (a controller with list(), or nothing). */
  panes: () => unknown;
  /** Tests. settings replaces fast.json; decider replaces the JEV client. A route made with it is never shared. */
  fast?: UiMinionDeps["fast"];
  onError: (err: unknown) => void;
}

/** One route per aux state dir: the fleet agent_turn (wireUiMinion) and the page chats (wireMinionPages) of one node share it. */
const sharedRoutes = new Map<string, FastRoute>();

/**
 * The skill router in WATCH-ONLY mode around this machine's own turns (its learned skills live here). It never
 * acts: it records what it would have picked and whether the big model's own run_skill agreed. fast.json mode off (the default) = nothing.
 */
export function minionFastRoute(o: MinionFastRouteOpts): FastRoute | null {
  let key = "";
  try {
    key = resolveAuxStateDir(o.stateDir);
    if (!o.fast) {
      const have = sharedRoutes.get(key);
      if (have) return have;
    }
    const state = key;
    const endpoint = o.coreEndpoint ?? process.env.TRELLIS_CORE_SOCKET?.trim() ?? "";
    const reader = o.fast ? undefined : createFastSettingsReader({ file: path.join(state, FAST_SETTINGS_FILE) });
    const settings = (): { mode: "off" | "shadow" | "on" } => (o.fast ? o.fast.settings() : reader!.get());
    // the daily cap in this machine's fast.json (0.5 when there is none), read through the same reader as the mode
    const cap = (): number => (reader ? reader.get().daily_cap_usd : 0.5);
    let decider: ReturnType<typeof createFastDecider> | undefined;
    const jev = (): Pick<ReturnType<typeof createFastDecider>, "choose" | "yesno"> | undefined =>
      o.fast?.decider ?? (endpoint ? (decider ??= createFastDecider({
        fetch: makeCoreFetch(endpoint, "jev", "model"),
        settings: () => ({ mode: settings().mode, readings: "off", provider: "typesafe", daily_cap_usd: cap() }),
        append: (kind, payload) => o.append(kind, payload as Record<string, unknown>) as never,
        todayFile: path.join(state, FAST_TODAY_FILE),
      })) : undefined);
    const panesRows = (): Array<Record<string, unknown>> => (o.panes() as { list?: () => Array<Record<string, unknown>> } | null | undefined)?.list?.() ?? [];
    const r = createRouteFast({
      decider: { choose: (q) => jev()?.choose(q as never) ?? Promise.resolve({ fallback: "no_egress" }), yesno: (q) => jev()?.yesno(q as never) ?? Promise.resolve({ fallback: "no_egress" }) },
      candidates: createCandidateSource({
        skillsDir: sharedSkillsDir(state),
        openApps: () => panesRows().map((row) => (typeof row["app"] === "string" ? row["app"] : "")).filter(Boolean),
      }),
    });
    const route = createFastRoute({
      settings,
      router: r.router,
      // the fleet's turns (observeSessionEvents) and the page chat's own turns (chatObservers) are both watched
      observe: (session_id, cb) => {
        const off = observeSessionEvents(session_id, cb);
        let set = chatObservers.get(session_id);
        if (!set) chatObservers.set(session_id, (set = new Set()));
        set.add(cb);
        return () => {
          off();
          const cur = chatObservers.get(session_id);
          cur?.delete(cb);
          if (cur && cur.size === 0) chatObservers.delete(session_id);
        };
      },
      append: (kind, payload) => o.append(kind, payload),
      model: r.model,
      stateDir: state,
      // Mode "on" runs a confident skill pick through the run_skill tool of this machine's own agent
      act: {
        agent: () => o.agent().then((a) => a ?? undefined),
        panes: panesRows,
        host: () => o.panes() as never,
        machine: () => os.hostname(),
      },
    });
    if (!o.fast) sharedRoutes.set(key, route);
    return route;
  } catch (err) {
    o.onError(err);
    return null;
  }
}

export function wireUiMinion(deps: UiMinionDeps): Disposer {
  const send = (kind: string, payload: TerminalOutPayload) => deps.port.call("fleet.send", { kind, payload });
  // One handler per agent name, kept for the registration: its seen-request_id set must survive between
  // deliveries (a command runs at most once), so a redelivered terminal.run does not run twice.
  const handlers = new Map<string, ReturnType<typeof createTerminalHandler>>();
  const handlerFor = (agentName: string) => {
    let h = handlers.get(agentName);
    if (!h) {
      h = createTerminalHandler({ core: (method, params) => deps.port.call(method, params), send, agentName, onError: deps.onError });
      handlers.set(agentName, h);
    }
    return h;
  };
  const openApp: OpenAppMinion = createOpenAppMinion({
    panes: () => (typeof deps.panes === "function" ? deps.panes() : deps.panes),
    agent: deps.agent,
    desktop: () => (deps.desktop ?? nodeDesktop)(), // R81: a desktop app is started by name on this machine's Windows desktop
    send: (kind, payload) => deps.port.call("fleet.send", { kind, payload }),
    onError: deps.onError,
  });
  // Agent Chat on the overlord acts on a pane shown in the canvas: same carrier, same pane controller
  const paneOp = createPaneOpMinion({
    panes: () => withExtTabs((typeof deps.panes === "function" ? deps.panes() : deps.panes) as unknown as PaneOpPanes | null | undefined),
    agent: deps.agent,
    send: (kind, payload) => deps.port.call("fleet.send", { kind, payload }),
    onError: deps.onError,
    ...(deps.approvals ? { notices: (fn) => deps.approvals!.subscribe(fn) } : {}),
  });
  // The skill router in WATCH-ONLY mode around this machine's own turn runner (its learned skills live here). It never
  // acts: it records what it would have picked and whether the big model's own run_skill agreed. fast.json mode off (the default) = nothing.
  minionSourceAudit = (kind, payload) => deps.port.ledgerAppend([{ kind, payload, sensitivity: "internal" } as never]);
  const fastRoute = minionFastRoute({
    stateDir: deps.stateDir,
    coreEndpoint: deps.coreEndpoint,
    append: (kind, payload) => deps.port.ledgerAppend([{ kind, payload, sensitivity: "internal" } as never]),
    agent: deps.agent,
    panes: () => (typeof deps.panes === "function" ? deps.panes() : deps.panes),
    fast: deps.fast,
    onError: deps.onError,
  });
  const ownTurn = async (req: { agent: string | undefined; prompt: string; session_id: string }): Promise<string> => {
    if (!deps.chatTurn) throw new Error("this machine has no agent runner");
    const agent = req.agent ?? (await deps.agent());
    if (!agent) throw new Error("no agent on this machine");
    // Note of this machine's mission work first, then the plain-reply rule, then the owner's words unchanged. A note that cannot be built is left out.
    const note = deps.taskContext && !req.session_id.startsWith("work:") ? await deps.taskContext().catch(() => "") : "";
    return deps.chatTurn({ agent, prompt: note ? withTaskContext(req.prompt, note, req.session_id) : withPlainRule(req.prompt, req.session_id), session_id: req.session_id }); // R69: the rule rides every owner-facing turn, in code
  };
  // "explore this app" sent here is run by Kheira in code on this machine: the safe exploring session starts first (after one
  // approval card here, K2: it was not typed on this machine), and only then the agent's turns run, until the time is up, saved to Learned skills
  const normalTurn = fastRoute ? fastRoute.wrap(ownTurn) : ownTurn;
  const exploringTurn = async (req: { agent: string | undefined; prompt: string; session_id: string }): Promise<string> => {
    // "use source code <folder>" is Kheira's, in code, after ONE approval card; the agent's turn never starts for it
    if (!req.session_id.startsWith("work:") && minionSourceChat().asks(req.prompt)) {
      const chatAgent = req.agent ?? (await deps.agent().catch(() => undefined));
      const said = await minionSourceChat().run({ prompt: req.prompt, session_id: req.session_id, ...(chatAgent ? { agent: chatAgent } : {}) });
      if (said !== null) return said;
    }
    // The overlord's chat sends a bare "stop" here while this node explores for that chat: it ends the
    // exploring session (explore_stop.ts) and never reaches the agent
    if (!req.session_id.startsWith("work:")) {
      const stopped = stopExploringTurn(splitCanvasHint(req.prompt).text, req.session_id);
      if (stopped !== null) return stopped;
    }
    if (req.session_id.startsWith("work:") || !matchExplore(splitCanvasHint(req.prompt).text)) return normalTurn(req);
    const session = nodeExploreSession();
    if (!session) return "This machine cannot explore an app right now (its learning service is not running), so I did not start.";
    const chatAgent = req.agent ?? (await deps.agent().catch(() => undefined));
    const done = await createExploreChat({
      session,
      turn: async (t) => ({ text: await ownTurn({ agent: req.agent, prompt: t.prompt, session_id: t.session_id }) }),
      ...(deps.chatCancel ? { cancel: async (session_id: string) => { const agent = chatAgent ?? (await deps.agent().catch(() => undefined)); if (agent) await deps.chatCancel!({ agent, session_id }); } } : {}),
      skillText: () => exploreSkillText(deps.stateDir ? resolveAuxStateDir(deps.stateDir) : undefined),
    })({ text: req.prompt, session_id: req.session_id, ...(chatAgent ? { agent: chatAgent } : {}) });
    return done ?? normalTurn(req);
  };
  const agentTurn = createAgentTurnMinion({
    runTurn: exploringTurn,
    send: (kind, payload) => deps.port.call("fleet.send", { kind, payload }),
    onError: deps.onError,
  });
  // The overlord's planner asks for this machine's learned skills (read-only); answered here, never run as a command
  // The overlord copies learned skills between machines over the same carrier (skills_op list / get / install / remove)
  const share = createNodeSkillShare({
    call: (method, params) => deps.port.call(method, params as never),
    append: (events) => deps.port.ledgerAppend(events),
    ...(deps.stateDir ? { stateDir: deps.stateDir } : {}),
    ...(deps.configDir ? { configDir: deps.configDir } : {}),
    ...(deps.auxToml ? { auxToml: deps.auxToml } : {}),
    ...(deps.machineName ? { machine: deps.machineName } : {}),
    panes: () => withExtTabs((typeof deps.panes === "function" ? deps.panes() : deps.panes) as unknown as PaneOpPanes | null | undefined),
  });
  setNodeSkillShare(share);
  const skillsMinion = createSkillsMinion({
    share,
    card: async (app) => ({ skills: await (deps.skillCard ?? nodeLearnSkillCard)(app) }),
    send: (kind, payload) => deps.port.call("fleet.send", { kind, payload }),
    onError: deps.onError,
  });
  const unsub = deps.port.subscribe(["terminal.run"], (d) => {
    if (isSkillsOp(d.envelope.payload)) {
      skillsMinion.handle(d.envelope.payload).catch(deps.onError);
      return;
    }
    if (agentTurn.handles(d.envelope.payload)) {
      agentTurn.handle(d.envelope.payload).catch(deps.onError);
      return;
    }
    if (paneOp.handles(d.envelope.payload)) {
      paneOp.handle(d.envelope.payload).catch(deps.onError);
      return;
    }
    // The overlord's clean-up question rides terminal.run too; missions.ts answers it (cleanup_hook.ts), here it is never run as a command
    if (isCleanupOp(d.envelope.payload)) {
      cleanupMinionHook()?.handle(d.envelope.payload).catch(deps.onError);
      return;
    }
    // the owner's "Open app..." rides terminal.run too (no new fleet kind): it is never a command
    if (openApp.handles(d.envelope.payload)) {
      openApp.handle(d.envelope.payload).catch(deps.onError);
      return;
    }
    const run = async (): Promise<void> => {
      const agentName = await deps.agent().catch((err) => (deps.onError(err), undefined));
      const payload = d.envelope.payload as { request_id?: unknown } | null;
      if (!agentName) {
        if (typeof payload?.request_id === "string" && payload.request_id) {
          await send("terminal.out", {
            request_id: payload.request_id,
            exit_code: -1,
            output: "",
            truncated: false,
            decision: "stopped",
            error: "no agent on this machine",
          });
        }
        return;
      }
      await handlerFor(agentName).handle({ kind: "terminal.run", payload: d.envelope.payload });
    };
    run().catch(deps.onError);
  });
  return async () => {
    unsub();
    if (nodeSkillShare() === share) setNodeSkillShare(null);
    minionSource?.close();
    minionSource = null;
  };
}

// ---- minion pages: the loopback page server and its ports -------------------------------------------

/** fleet.status of the minion core -> the join state of the page (docs/spec/05-design.md fleet.status). */
export function joinFromFleetStatus(port: Pick<FleetCorePort, "call">): () => Promise<JoinInfo> {
  return async () => {
    const st = await port.call<{ state?: string; overlord?: string }>("fleet.status", {});
    const state: JoinInfo["state"] = st.state === "connected" || st.state === "read-only" ? "joined" : st.state === "connecting" ? "pending" : "none";
    return { state, ...(st.overlord ? { overlord: st.overlord } : {}) };
  };
}

/** fleet.status of the minion core -> the plain Nous {state, line} of the Welcome page. */
export function nousFromFleetStatus(port: Pick<FleetCorePort, "call">): () => Promise<{ state: string; line: string } | undefined> {
  return async () => {
    const st = await port.call<{ nous?: { state?: unknown; line?: unknown } }>("fleet.status", {});
    const state = typeof st?.nous?.state === "string" ? st.nous.state : "";
    const line = typeof st?.nous?.line === "string" ? st.nous.line : "";
    return state ? { state, line } : undefined;
  };
}

function taskTitle(body: unknown): string {
  let text = "";
  if (typeof body === "string") text = body;
  else if (body && typeof body === "object") {
    const o = body as Record<string, unknown>;
    const pick = [o.title, o.instruction, o.goal, o.text, o.prompt].find((v) => typeof v === "string" && v.trim() !== "");
    text = typeof pick === "string" ? pick : JSON.stringify(body);
  }
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > 140 ? `${line.slice(0, 137)}...` : line;
}

/** Remembers the task.assign this minion received since it started; the state comes from the TaskRunner. */
export function createTaskTracker(deps: {
  port: Pick<FleetCorePort, "subscribe">;
  state: (taskId: string) => MinionTask["state"] | undefined;
  now?: () => Date;
  max?: number;
}): { tasks(): Promise<MinionTask[]>; close(): void } {
  const now = deps.now ?? (() => new Date());
  const max = deps.max ?? 200;
  const seen: MinionTask[] = [];
  const off = deps.port.subscribe(["task.assign"], (d) => {
    const p = d.envelope.payload as { task_id?: unknown; mission_id?: unknown; body?: unknown } | null;
    if (!p || typeof p.task_id !== "string" || seen.some((t) => t.task_id === p.task_id)) return;
    seen.unshift({
      task_id: p.task_id,
      title: taskTitle(p.body) || p.task_id,
      state: "queued",
      ...(typeof p.mission_id === "string" && p.mission_id ? { mission_id: p.mission_id } : {}),
      assigned_at: now().toISOString(),
    });
    seen.length = Math.min(seen.length, max);
  });
  return {
    tasks: async () => seen.map((t) => ({ ...t, state: deps.state(t.task_id) ?? t.state })),
    close: off,
  };
}

/** What the browser add-on's side panel sends with a chat message (POST /mission/api/assist, screen "browser"): the tabs it has attached. */
export interface AddonMessageContext {
  active_tab?: { tab_id?: number | string; title?: string; url?: string } | null;
  attached_tabs?: Array<{ tab_id?: number | string; title?: string; url?: string }>;
}

/** The add-on tab (a pane row the learn wiring lists) the owner means: the add-on's active tab, else its only attached one. */
export function attachedTabPane(rows: readonly ExplorePaneRow[], ctx: AddonMessageContext): string | undefined {
  const tabs = rows.filter((r) => r.via_addon === true);
  if (tabs.length === 0) return undefined;
  const same = (t: { tab_id?: number | string; url?: string } | null | undefined): ExplorePaneRow | undefined => {
    if (!t) return undefined;
    if (t.tab_id !== undefined && t.tab_id !== "") {
      const id = String(t.tab_id);
      const byId = tabs.find((r) => r.pane_id.startsWith(`x-${id}-`));
      if (byId) return byId;
    }
    return t.url ? tabs.find((r) => r.url === t.url) : undefined;
  };
  const active = same(ctx.active_tab);
  if (active) return active.pane_id;
  const attached = (ctx.attached_tabs ?? []).map(same).filter((r): r is ExplorePaneRow => !!r);
  if (attached.length === 1) return attached[0]!.pane_id;
  return tabs.length === 1 ? tabs[0]!.pane_id : undefined;
}

/** A request's body, read in front of the page route that reads it again: it gets it back exactly as it came. */
async function peekBody(req: import("node:http").IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const c of req) {
      const b = Buffer.isBuffer(c) ? c : Buffer.from(c as string);
      size += b.length;
      if (size <= 1024 * 1024) chunks.push(b); // a body past the route's own limit (64 KiB) is still too large for it; the rest is only read, not kept
    }
  } finally {
    const buf = Buffer.concat(chunks);
    Object.defineProperty(req, Symbol.asyncIterator, { configurable: true, value: async function* () { yield buf; } });
  }
  return Buffer.concat(chunks);
}

/**
 * "approve" / "yes" / "deny" typed in a MISSION's chat of this
 * page answers the one approval of that mission that waits here, instead of going to its running task as guidance. Put in front of the
 * page route (which only steers); anything else passes through untouched. `lines()` are what was said, for the mission's chat history.
 */
export function createMinionMissionWords(o: {
  approvals: Pick<ChatApprovals, "messages" | "decide"> & Partial<Pick<ChatApprovals, "open">>;
  now?: () => Date;
  /** Keeps what was said in the mission's session, so its chat still shows it after a restart. */
  ledger?: MissionLedger;
  onError?: (err: unknown) => void;
}): {
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => Promise<boolean>;
  lines(): WorkLine[];
} {
  const said: WorkLine[] = [];
  let n = 0;
  return {
    async handler(req, res) {
      if (req.method !== "POST" || new URL(req.url ?? "/", "http://x").pathname !== "/mission/api/assist") return false;
      let b: { text?: unknown; mission_id?: unknown };
      try {
        b = JSON.parse((await peekBody(req)).toString("utf8")) ?? {};
      } catch {
        return false; // the route says what is wrong with the body
      }
      const mission = typeof b.mission_id === "string" ? b.mission_id.trim() : "";
      const text = typeof b.text === "string" ? b.text.trim() : "";
      if (!mission || !approvalWordOf(text)) return false;
      const say = await answerByWords(o.approvals, approvalsOfMission({ approvals: o.approvals }, mission), text, "owner");
      if (!say) return false;
      const at = (o.now?.() ?? new Date()).toISOString();
      const id = `approve-words-${Date.parse(at)}-${++n}`; // never an id from before a restart
      const line = `You said "${text}". ${say}`;
      said.push({ id, task_id: "", mission_id: mission, at, text: line });
      if (said.length > 100) said.splice(0, said.length - 100);
      await o.ledger?.append([missionChatRecord(mission, { id, at, line })]).catch((err) => o.onError?.(err)); // the approval is answered either way
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      res.end(JSON.stringify({ msg_id: `agent:${id}`, say, patch: null }));
      return true;
    },
    lines: () => said.slice(),
  };
}

/**
 * The add-on's side panel talks to this page server (POST /mission/api/assist). The page route hands the chat only the words, so
 * this handler, put in front of it, keeps the rest of that message (which tabs are attached) for the chat and then gives the route its
 * body back unchanged. It never answers anything itself.
 */
export function createAddonContextSniffer(o: { now?: () => number; maxAgeMs?: number } = {}): { handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => Promise<boolean>; take(text: string): AddonMessageContext | undefined } {
  const clock = o.now ?? Date.now;
  const maxAge = o.maxAgeMs ?? 15_000;
  let last: { text: string; at: number; ctx: AddonMessageContext } | undefined;
  return {
    async handler(req, res) {
      void res;
      if (req.method !== "POST" || new URL(req.url ?? "/", "http://x").pathname !== "/mission/api/assist") return false;
      const buf = await peekBody(req);
      try {
        const b = JSON.parse(buf.toString("utf8")) as { screen?: unknown; text?: unknown; context?: unknown };
        if (b && b.screen === "browser" && typeof b.text === "string" && b.context && typeof b.context === "object") last = { text: b.text.trim(), at: clock(), ctx: b.context as AddonMessageContext };
        else last = undefined;
      } catch {
        last = undefined;
      }
      return false;
    },
    take(text) {
      const l = last;
      last = undefined;
      return l && l.text === text.trim() && clock() - l.at <= maxAge ? l.ctx : undefined;
    },
  };
}

// ---- the page chat across a restart (K45): which session it is, and its last lines from this node's ledger ----

/** `used`: an owner turn has run in the session, so the ledger must have it. */
interface PageChatState {
  session_id: string;
  generation: number;
  used: boolean;
}

function readPageChatState(file: string): PageChatState | null {
  try {
    const v = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<PageChatState> | null;
    return v && typeof v.session_id === "string" && v.session_id.startsWith("minion-page") && Number.isSafeInteger(v.generation) ? (v as PageChatState) : null;
  } catch {
    return null;
  }
}

/** The owner's own words of a stored prompt: follow-ups, the work note and the add-on notice go in front of them (ownerTurn, agent-runtime steer.ts). */
function ownerWordsOf(prompt: string): string {
  const FENCE_END = "\n</untrusted>";
  let t = prompt;
  if (t.startsWith("Follow-up from ")) t = t.replace(/^[\s\S]*?\n\n/, "");
  if (t.startsWith(TASK_CONTEXT_HEAD)) t = t.slice(t.indexOf(FENCE_END) + FENCE_END.length).trimStart();
  return t.replace(/^Browser add-on update notice \(.*\n\n/, "").trim();
}

/**
 * The lines a chat session shows, from its user_msg / assistant_msg events (no other kind is asked for, so no approval event is read).
 * A secret event hides its whole turn. Null: the ledger has nothing of this session.
 */
async function pageChatLines(ledger: Pick<MissionLedger, "read">, session_id: string): Promise<ChatMessage[] | null> {
  const rows: LedgerRow[] = [];
  for (let next = 0; ; ) {
    const res = await ledger.read({ from_seq: next, limit: 500, filter: { kinds: ["user_msg", "assistant_msg"], session_id } });
    const got = Array.isArray(res) ? res : (res?.events ?? []);
    rows.push(...got);
    const after = (got.at(-1)?.seq ?? -1) + 1;
    if (got.length < 500 || after <= next) break;
    next = after;
  }
  if (rows.length === 0) return null;
  const secret = (e: LedgerRow): boolean => (e as { sensitivity?: unknown }).sensitivity === "secret";
  const hidden = new Set(rows.filter(secret).map((e) => e.turn_id));
  const out: ChatMessage[] = [];
  for (const e of rows) {
    const p = e.payload ?? {};
    if (secret(e) || (e.turn_id && hidden.has(e.turn_id)) || p.trigger || p.skill || p.progress === true) continue;
    const blocks = (Array.isArray(p.content) ? p.content : []) as Array<{ type?: string; text?: unknown }>;
    if (blocks.some((b) => b?.type === "toolCall")) continue;
    const raw = blocks.map((b) => (b?.type === "text" && typeof b.text === "string" ? b.text : "")).filter(Boolean).join("\n");
    const owner = e.kind === "user_msg";
    const text = owner ? ownerWordsOf(raw) : cleanReply(raw).trim();
    if (text) out.push({ msg_id: `ledger-${e.seq}`, role: owner ? "owner" : "agent", text, at: e.ts ?? "" });
  }
  return out;
}

// ---- "open <address> in the canvas" on the page chat (K50) ----

/** The address of the owner's words when they ask for it in Kheira's canvas, on this machine; the grammar is Agent Chat's on the overlord. */
function canvasAddressOf(text: string): string | undefined {
  const act = pageActionOf(text);
  if (act?.page_action !== "open_app" || act.args.machine) return undefined;
  return /^(https?:\/\/\S+) in the canvas$/.exec(String(act.args.app))?.[1];
}

type CanvasOpen = { url: string; real_browser: false; canvas: "main" };

/** This machine's own Open app route, then Main canvas: the route opens the pane but does not place it. Throws the route's plain error. */
async function openInPageCanvas(port: number, body: CanvasOpen): Promise<void> {
  const post = async (route: string, payload: object): Promise<{ node_id?: string; pane_id?: string }> => {
    const res = await fetch(`http://127.0.0.1:${port}/mission/api/minion/${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const out = (await res.json().catch(() => null)) as { node_id?: string; pane_id?: string; error?: { message?: string } } | null;
    if (!res.ok || !out) throw new Error(out?.error?.message || `I could not open ${body.url} in the Kheira canvas: Kheira's own browser is not available on this machine.`);
    return out;
  };
  const opened = await post("open-app", body);
  await post("canvas", { key: `${opened.node_id}\0${opened.pane_id}` });
}

/**
 * Agent Chat of the minion page: the owner's text goes to the node's default agent as one turn.
 * `ready` settles once the session of before the restart and its last lines are loaded; it never rejects.
 */
export function createMinionChat(deps: {
  /** This node's aux state dir: the current session id is kept there. Absent: every start is a fresh `minion-page`. */
  stateDir?: string;
  /** This node's ledger, for the last lines of that session. */
  ledger?: Pick<MissionLedger, "read">;
  turns: () => Promise<Pick<AuxTurns, "turn">>;
  agent: () => Promise<string | undefined>;
  now?: () => Date;
  max?: number;
  /** Agent control (agent_control.ts): while the owner's message runs, the agent's pane actions count as the owner's. */
  ownerTurns?: Pick<OwnerTurns, "begin">;
  /** Approvals the agent waits on, shown in the chat with Approve / Deny. */
  approvals?: Pick<ChatApprovals, "messages"> & Partial<Pick<ChatApprovals, "cancelAll" | "subscribe" | "decide" | "open">>;
  /** The agent's own name (Welcome page); replies shown to the owner start with "<Name>: ". Omitted = no prefix. */
  agentName?: () => string;
  /** Owner login / display names to strip from the start of a reply. */
  ownerNames?: () => readonly string[];
  /** The short, fresh note of this machine's mission work; goes in front of the owner's words for the agent (the chat history keeps what the owner typed). */
  taskContext?: () => Promise<string>;
  /** The node's JEV watch (minionFastRoute). Every finished owner turn of this chat is recorded once; the answer is the turn's own. */
  fast?: Pick<FastRoute, "wrap"> | null;
  /** Opens "open <address> in the canvas" in Kheira's own browser and shows it in Main canvas, with no model turn; rejects with the plain reason. */
  openInCanvas?: (body: CanvasOpen) => Promise<void>;
  /** Connected browser add-on version status so minion chat names an out-of-date add-on plainly. */
  browserStatus?: () => ExtStatusSummary | null | undefined;
  /**
   * "explore this app" typed in this chat (the page's chat, or the browser add-on's side panel, which talks to this page server) is run
   * by Kheira in code, exactly like Agent Chat on the overlord: the safe exploring session starts first (ONE approval card), then the
   * agent's turns run on the app the owner sees (the tab attached in the add-on, or the canvas app), never on a pane the agent opens.
   */
  explore?: {
    session: () => ExploreSessionPort | null;
    skillText?: () => string | undefined | Promise<string | undefined>;
    /** What the add-on sent with this very message (its attached and active tabs), when it came from the add-on. */
    incoming?: (text: string) => AddonMessageContext | undefined;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => () => void;
  };
}): MinionChat & { ready: Promise<void> } {
  const now = deps.now ?? (() => new Date());
  const max = deps.max ?? 60;
  const log: ChatMessage[] = [];
  // One continuing agent session for the minion page; New chat (POST /mission/api/assist/new) starts another.
  const stateFile = deps.stateDir ? path.join(deps.stateDir, "minion-page-chat.json") : undefined;
  const stored = stateFile ? readPageChatState(stateFile) : null;
  let generation = stored?.generation ?? 0;
  let sessionId = stored?.session_id ?? "minion-page";
  let used = stored?.used === true;
  const saveSession = (isUsed: boolean): void => {
    used = isUsed;
    if (!stateFile) return;
    try {
      atomicWriteJsonSync(stateFile, { session_id: sessionId, generation, used } satisfies PageChatState);
    } catch (err) {
      console.warn(`minion page: the chat's session was not saved, a restart will not keep it: ${(err as Error).message}`);
    }
  };
  const restore = async (): Promise<void> => {
    if (!used) return;
    const lines = deps.ledger ? await pageChatLines(deps.ledger, sessionId).catch(() => null) : null;
    if (!lines) {
      sessionId = "minion-page"; // the session is gone or cannot be read: a fresh chat (the file stays for the next start)
      used = false;
      return;
    }
    const name = deps.agentName?.();
    log.push(...lines.slice(-max).map((m) => (m.role === "agent" && name ? { ...m, text: applyNamePrefix(m.text, name, deps.ownerNames?.()) } : m)));
  };
  const ready = restore();
  let lastAgent: string | undefined; // the agent this chat last talked to: New chat lets go of the tabs its session held
  // Approvals asked before New chat are not part of the new chat (an answered one never comes back; one still waiting stays)
  let since = "";
  // The step lines of Agent Chat ("verbose"): the turn's tool events, approvals and steers of this chat's running message
  const stepFeed = createStepFeed({ now });
  deps.approvals?.subscribe?.((n) => stepFeed.notice(n));
  const push = (role: ChatMessage["role"], text: string, side = false, steps: ChatStep[] = []): string => {
    const msg_id = `c${log.length}-${Date.now()}`;
    log.push({ msg_id, role, text, ...(side ? { side: true } : {}), ...(steps.length ? { steps } : {}), at: now().toISOString() });
    if (log.length > max) log.splice(0, log.length - max);
    return msg_id;
  };
  // How many of the owner's messages are being answered right now (/stop and /steer need to know)
  let running = 0;
  // The owner's messages of this chat run one at a time, in order (turn_queue.ts): a message sent while the agent still answers
  // waits for its turn instead of being refused by the runtime ("turn already running", HTTP 500 before); its line goes into the chat
  // when its turn starts, so every answer sits under its own question
  const queue = createChatQueue();
  const currentExtNotice = (): string => extUpdateMessage(deps.browserStatus ? deps.browserStatus() : getRegisteredBrowserStatus(), true) ?? "";
  // The owner's turn, watched by the node's JEV (watch mode records one fast_decision per finished turn and never changes the
  // answer; O9 review: explore requests' turns go through here too). The router sees the owner's own words; the note of this machine's work is added inside, as it always was.
  // `stepsOf`: the chat whose live step lines show this turn's steps (an exploring turn runs in its own agent session)
  const ownerTurn = async (agent: string, text: string, forSession?: string, stepsOf?: string): Promise<Awaited<ReturnType<Pick<AuxTurns, "turn">["turn"]>>> => {
    const sid = forSession ?? sessionId;
    if (!used && sid === sessionId) saveSession(true);
    let out: Awaited<ReturnType<Pick<AuxTurns, "turn">["turn"]>> | undefined;
    const run = async (req: { prompt: string; session_id: string }): Promise<string> => {
      const note = deps.taskContext ? await deps.taskContext().catch(() => "") : "";
      const extNotice = currentExtNotice();
      const fullNote = extNotice
        ? `${note ? `${note}\n\n` : ""}Browser add-on update notice (if the owner asks about the browser add-on or why it did not work, tell them this exact line): ${extNotice}`
        : note;
      const fastEvent = deps.fast ? chatOnEvent(req.session_id) : undefined;
      const stepEvent = stepFeed.observer(chatKey(stepsOf ?? req.session_id));
      const onEvent = (ev: TurnEvent): void => {
        stepEvent(ev);
        fastEvent?.(ev);
      };
      out = await (await deps.turns()).turn(agent, withTaskContext(req.prompt, fullNote, req.session_id, { plain: false }), { session_id: req.session_id, ...(onEvent ? { onEvent } : {}) });
      return out.text ?? "";
    };
    if (!deps.fast) {
      await run({ prompt: text, session_id: sid });
      return out!;
    }
    const reply = await deps.fast.wrap(run)({ prompt: text, session_id: sid });
    // the turn's own result; only a reply the fast path itself gave (mode "on") has no turn behind it
    return out ?? { stop_reason: "end", text: reply };
  };
  // This chat's exploring requests, so a bare "stop" typed while one runs ends it (explore_chat_stop.ts)
  const exploreStops = createChatExploreStops();
  // The exploring's agent turns run in their own agent session (like a machine's turn on the overlord),
  // so the chat's agent session stays free and a question typed during a 15-30 min exploring is answered at once. The chat session id
  // still names the exploring for its stops (isExploring, Watch/Learn's Stop); only the agent runtime session differs.
  const exploreAgentSession = (chat: string): string => `${chat}~explore`;
  const exploreAsk = async (agent: string, text: string): Promise<{ say: string; stopped: boolean }> => {
    const chat = sessionId;
    const run = exploreStops.begin(chat, chat);
    let say = "";
    try {
      say = await exploreAskInner(agent, text);
    } finally {
      run.end(say);
    }
    return { say, stopped: run.stopped() };
  };
  const exploreAskInner = async (agent: string, text: string): Promise<string> => {
    const ex = deps.explore!;
    const session = ex.session();
    if (!session) return "This machine cannot explore an app right now (its learning service is not running), so I did not start.";
    const ctx = ex.incoming?.(text);
    const rows = await Promise.resolve(session.panes()).catch(() => [] as ExplorePaneRow[]);
    const addonPane = ctx ? attachedTabPane(rows, ctx) : undefined;
    const ask = createExploreChat({
      session,
      turn: async (t) => {
        // every turn is the owner's own request: the agent's pane actions pass the trust-mode gate (as in a normal chat turn)
        const turn = deps.ownerTurns?.begin(agent);
        try {
          const out = await ownerTurn(agent, t.prompt, exploreAgentSession(t.session_id), t.session_id);
          return { text: cleanReply(out.text ?? "").trim(), ...(out.stop_reason !== undefined ? { stop_reason: out.stop_reason } : {}) };
        } finally {
          turn?.end();
        }
      },
      // A stop (chat "stop", /stop, Watch/Learn's Stop) cancels the running agent turn
      cancel: async (session_id: string) => {
        const t = (await deps.turns()) as Partial<Pick<AuxTurns, "cancel">>;
        await t.cancel?.(agent, exploreAgentSession(session_id));
      },
      ...(ex.skillText ? { skillText: ex.skillText } : {}),
      ...(ex.now ? { now: ex.now } : {}),
      ...(ex.setTimer ? { setTimer: ex.setTimer } : {}),
    });
    const said = await ask({ text, session_id: sessionId, agent, asked_here: true, ...(addonPane ? { addonPane } : {}) }); // K2: typed on this machine
    return said ?? "I could not tell what to explore.";
  };
  const askInner = async (text: string, key: string, ownerLine: () => void): Promise<string> => {
      const agent = await deps.agent();
      if (!agent) throw new CoreError({ code: "E_UNAVAILABLE", message: "No agent is running on this machine yet." });
      lastAgent = agent;
      const asked = generation; // D101: an answer that arrives after New chat belongs to the old chat and is not put in the new one
      ownerLine(); // R181: the owner's line goes in when its turn starts, so the answer below it is its own
      // A bare "stop" while this chat explores ends the exploring session (its turn is cancelled) and gets
      // ONE line, the session's own; "stop" with nothing exploring goes to the agent as before
      if (isExploreStop(text) && exploreStops.running(sessionId)) {
        let say = (await exploreStops.stop(sessionId)) ?? STOPPED_EXPLORING;
        if (deps.agentName) say = applyNamePrefix(say, deps.agentName(), deps.ownerNames?.());
        if (asked === generation) push("agent", say);
        return say;
      }
      // "use source code <folder>" on this machine's own page chat: the same flow, after ONE approval card
      if (minionSourceChat().asks(text)) {
        let say = await minionSourceChat().run({ prompt: text, session_id: sessionId, agent });
        if (say !== null) {
          if (deps.agentName) say = applyNamePrefix(say, deps.agentName(), deps.ownerNames?.());
          if (asked === generation) push("agent", say);
          return say;
        }
      }
      // An explore request is Kheira's, in code (the same path as Agent Chat on the overlord)
      if (deps.explore && matchExplore(text)) {
        const ran = await exploreAsk(agent, text);
        let say = ran.say;
        if (deps.agentName) say = applyNamePrefix(say, deps.agentName(), deps.ownerNames?.());
        // the chat's "stop" already posted this closing line as its one reply
        if (asked === generation && !ran.stopped) push("agent", say);
        return say;
      }
      // Kheira's own, in code: a model turn leaves real_browser out, and with the add-on paired that is a tab in the owner's Edge (K49)
      const inCanvas = deps.openInCanvas ? canvasAddressOf(text) : undefined;
      if (inCanvas) {
        let say = await deps.openInCanvas!({ url: inCanvas, real_browser: false, canvas: "main" }).then(
          () => `Opened ${inCanvas} in the Kheira canvas.`,
          (err: Error) => err.message,
        );
        if (deps.agentName) say = applyNamePrefix(say, deps.agentName(), deps.ownerNames?.());
        if (asked === generation) push("agent", say);
        return say;
      }
      // The owner asked for whatever the agent does in this turn: its pane actions pass the trust-mode gate
      // (owner_chat_request) and are reported back below.
      const turn = deps.ownerTurns?.begin(agent);
      const ranIn = sessionId;
      let out: Awaited<ReturnType<Pick<AuxTurns, "turn">["turn"]>> | undefined;
      let why = ""; // K31: the model's own words for a turn that ended in error, when it gave them
      try {
        out = await ownerTurn(agent, text);
      } catch (err) {
        why = String((err as { message?: unknown } | null)?.message ?? "").replace(/\s+/g, " ").trim().slice(0, 160);
      } finally {
        turn?.end();
      }
      if (!out || out.stop_reason === "error") {
        // Say so once, and let go of the tabs this chat held (they stayed held for ten minutes), so the next message is not refused
        nodeHolds()?.releaseSession({ kind: "chat", id: chatSessionKey(agent, ranIn) });
        let closing = `The model stopped answering${why ? ` (${why})` : ""}, so the answer was not finished. What was already done on the page stays done; send it again if it did not work.`;
        if (deps.agentName) closing = applyNamePrefix(closing, deps.agentName(), deps.ownerNames?.());
        if (asked === generation) push("agent", closing);
        return closing;
      }
      let say = cleanReply(out.text ?? "").trim() || (out.stop_reason === "end" ? "(no answer)" : `The agent stopped: ${out.stop_reason}.`);
      if (deps.agentName) say = applyNamePrefix(say, deps.agentName(), deps.ownerNames?.());
      const did = turn ? reportLines(turn.reports) : [];
      if (did.length) say += `\n\nWhat I did:\n${did.join("\n")}`;
      // The reply is checked against the pane steps this turn really ran (only when the turn is observed).
      const note = turn ? evidenceNote(text, say, turn.reports.map((r) => ({ ok: r.ok, kind: /^\W*(snapshot|read)\b/i.test(r.summary) ? "snapshot" : "act" }))) : "";
      if (note) say += `\n\n${note}`;
      const extNotice = currentExtNotice();
      if (extNotice && turn && turn.reports.some((r) => !r.ok) && !say.includes(extNotice)) {
        say += `\n\n${extNotice}`;
      }
      if (asked === generation) push("agent", say, false, stepFeed.live(key));
      return say;
  };
  const runCommand = createMinionChatCommand({
    agent: deps.agent,
    sessionId: () => sessionId,
    running: () => running > 0,
    push: (role, text, side) => void push(role, text, side === true),
    history: () => log,
    ...(deps.approvals?.cancelAll ? { closeApprovals: () => void deps.approvals!.cancelAll!() } : {}),
    turns: async () => agentControlOf((await deps.turns()) as never),
  });
  /** One owner message, now (its turn in the queue has come, or it is a stop that never waits). */
  const runOne = async (text: string, ownerLine: () => void): Promise<string> => {
    running++;
    const key = chatKey(sessionId);
    stepFeed.begin(key);
    try {
      return await askInner(text, key, ownerLine);
    } finally {
      stepFeed.end(key);
      running--;
    }
  };
  /** /stop (or a bare "stop" typed while a turn runs): the messages still waiting are dropped, then the running turn is stopped. */
  // Drops what waits for the chat AND for its exploring (queue keys `chat` and `chat|explore`); a /stop also cancels
  // the exploring's agent turn, as it did when that turn ran in the chat's own session
  const stopNow = async (by: string, typed?: string) => {
    const chat = sessionId;
    const dropped = queue.dropChat(chat);
    if (exploreStops.running(chat)) {
      const agent = await deps.agent().catch(() => undefined);
      const t = agent ? ((await deps.turns().catch(() => undefined)) as Partial<Pick<AuxTurns, "cancel">> | undefined) : undefined;
      if (agent) await Promise.resolve(t?.cancel?.(agent, exploreAgentSession(chat))).catch(() => undefined);
    }
    return runCommand("stop", "", by, { ...(typed ? { typed } : {}), extra: droppedLine(dropped) });
  };
  return {
    ready,
    reset() {
      if (lastAgent) nodeHolds()?.releaseSession({ kind: "chat", id: chatSessionKey(lastAgent, sessionId) });
      generation += 1;
      sessionId = `minion-page-${generation}-${now().getTime().toString(36)}`;
      saveSession(false);
      log.splice(0, log.length);
      since = now().toISOString();
      return sessionId;
    },
    session: () => sessionId,
    history: () =>
      deps.approvals
        ? [...log, ...deps.approvals.messages().filter((m) => m.approval.state === "pending" || m.at >= since)].sort((a, b) => a.at.localeCompare(b.at))
        : log.slice(),
    async ask(text) {
      const chat = sessionId;
      // "approve" / "yes" / "deny" answers the one card that waits in this machine's own chat (never a mission's); it never
      // waits behind the running turn, which may be the very turn that waits for this answer
      const decide = deps.approvals?.decide;
      if (decide && approvalWordOf(text)) {
        const approvals = deps.approvals!;
        const say = await answerByWords({ decide: decide.bind(approvals) }, approvalsForChat({ approvals }, undefined), text, "owner");
        if (say) {
          push("owner", text);
          push("agent", say);
          return say;
        }
      }
      // A bare "stop" never waits behind the running turn: while this chat explores it ends the exploring (askInner, as before);
      // while an ordinary turn runs it is the /stop command (the turn is cancelled, the messages still waiting are dropped)
      if (isExploreStop(text) && queue.busy(chat) && !exploreStops.running(chat)) {
        const r = await stopNow("owner", text);
        return r.say;
      }
      if (isExploreStop(text) && exploreStops.running(chat)) {
        queue.drop(`${chat}|explore`); // R181 review fix: an exploring request that waits behind this one is dropped with it
        return runOne(text, () => push("owner", text));
      }
      const asked = generation;
      // One queue per agent session, like the overlord (assist.ts queueKey): an exploring request waits
      // only behind another exploring (and says so at once in the chat); any other message only behind the chat's own answers
      const exploring = !!deps.explore && matchExplore(text);
      const key = exploring ? `${chat}|explore` : chat;
      const onWait = exploring ? () => void push("agent", waitingLine(text, "the exploring that runs now")) : undefined;
      try {
        return await queue.run(
          key,
          async () => {
            // New chat was pressed while this message waited: it belongs to the old chat and is not sent
            if (asked !== generation) return NOT_SENT_NEW_CHAT;
            return runOne(text, () => push("owner", text));
          },
          onWait ? { onWait } : undefined,
        );
      } catch (e) {
        if (e instanceof ChatDropped) return NOT_SENT_STOPPED;
        throw e;
      }
    },
    steps: () => stepFeed.live(chatKey(sessionId)),
    /** /stop, /steer and /btw of this page's Agent Chat and of the add-on's side panel. Never waits behind the running turn. */
    command: async (name, text, by) => {
      if (name === "stop") return stopNow(by);
      const r = await runCommand(name, text, by);
      // Guidance that reached the running turn shows as a step line
      if (name === "steer" && r.kind === "steer" && r.queued === "steer") stepFeed.steer(chatKey(sessionId), text);
      return r;
    },
  };
}

type HttpHandler = (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse) => Promise<boolean>;
function composeHttp(...hs: HttpHandler[]): HttpHandler {
  return async (req, res) => {
    for (const h of hs) if (await h(req, res)) return true;
    return false;
  };
}

export interface MinionPagesWiring {
  port: Pick<FleetCorePort, "call" | "subscribe">;
  /** This node's Windows desktop for the page's Open app (default: panes.ts nodeDesktop). */
  desktop?: () => OpenAppDesktop | null | undefined;
  runner?: { state(taskId: string): MinionTask["state"] | undefined } | null;
  /** Where the chat's note of this machine's mission work reads the runner's records (default: the node's one recorder). */
  work?: Pick<WorkRecorder, "tasks">;
  turns: () => Promise<Pick<AuxTurns, "turn" | "listAgents">>;
  /** The node's context meter (default: the node's one). */
  contextMeter?: ContextMeterPort;
  stateDir?: string;
  configDir?: string;
  auxToml?: AuxToml;
  /** tests. settings replaces fast.json; decider replaces the JEV client (same as wireUiMinion's `fast`). */
  fast?: UiMinionDeps["fast"];
  /** Agent control from Agent Chat (agent_control.ts); without it the chat is a plain turn. */
  control?: { ownerTurns: Pick<OwnerTurns, "begin">; approvals: ChatApprovals };
  /** The browser extension of this node: Connect my browser, pairing and the session on the loopback page server. */
  browserExt?: import("../../mission/src/browserext/index.ts").BrowserExtHttp;
  /** This node's pane controller (the one the overlord and missions open apps on): the page's canvas shows its panes. */
  panes?: LocalPaneController | null;
  /** The local core socket: live frames of the canvas stream come through it. Tests inject `canvasCore` instead. */
  coreEndpoint?: string;
  canvasCore?: CoreBridge;
  /** Override model catalog transport in tests (default: egressModelsGet(coreEndpoint)). */
  modelsGet?: ModelsGet;
  onError: (err: unknown) => void;
}

/** What the minion page needs of the node's pane controller (PaneController, behind the browser extension proxy). */
export interface LocalPaneController {
  list(agentId?: string): Array<Record<string, unknown>>;
  /** trellisOnly: an explicit Trellis-browser open; a controller wrapped with the add-on's tabs must not turn it into a real tab. */
  open(p: { agentId: string; sessionId?: string; url: string; stamp?: Record<string, string>; trellisOnly?: boolean }): Promise<{ pane: { pane_id: string; title?: string } }>;
  close(paneId: string, reason: string): Promise<void>;
  applyLease(req: LeaseRequest): Promise<unknown>;
  get?(paneId: string): LocalPane | undefined;
  /** Frames of this node's own panes for the page's canvas, without the core (a minion core does not loop them back). */
  canvasBridge?(from: () => string): CoreBridge;
}
/** The part of a controller Pane the human input path uses. */
export interface LocalPane {
  id: string;
  page: import("../../pane/src/live/input.ts").InputForwarderOptions["cdp"];
  lease: { state(): { state: "agent" | "human" | "paused"; holder: string; leaseId?: string }; humanInput(): void };
  clock: () => number;
  agentId: string;
  actor: { nextStep: number };
  ev: { sessionId?: string };
}

const OWNER_STAMP = "minion-page-owner";

/** Who opened a pane, for the picker: the owner here, the overlord (Open app on its page), or a mission task. */
export function paneOpener(row: { source?: unknown; opened_by?: unknown }): "owner" | "overlord" | "mission" {
  if (row.source !== "owner_open_app") return "mission";
  return row.opened_by === OWNER_STAMP ? "owner" : "overlord";
}

/**
 * The local pane host of the minion page: list, open, close, take over / hand back and human input go straight to the
 * node's own pane controller (no core round trip; only the ledger append of a human action uses the core port).
 */
export function createMinionPaneHost(d: {
  panes: LocalPaneController;
  core: Pick<FleetCorePort, "call">;
  agent: () => Promise<string | undefined>;
  /** This node's Windows desktop; absent or null on a node that is not Windows. */
  desktop?: () => OpenAppDesktop | null | undefined;
  /** This machine's name for the owner's words and the audit note. */
  machine?: () => string;
  now?: () => number;
}): MinionPaneHost {
  const now = d.now ?? Date.now;
  const forwarders = new Map<string, { fwd: InputForwarder; seq: number }>();
  const row = (p: Record<string, unknown>): MinionPaneRow => {
    const lease = (p.lease ?? {}) as { state?: string; holder?: string; lease_id?: string };
    const rawMission = typeof p.mission_id === "string" && p.mission_id.trim()
      ? p.mission_id.trim()
      : (typeof p.session_id === "string" && p.session_id.startsWith("mission:")
        ? p.session_id.slice("mission:".length).split(":")[0].trim()
        : "");
    return {
      pane_id: String(p.pane_id),
      title: String(p.title || p.app || p.url || p.pane_id),
      url: String(p.url || p.app || ""),
      opened_by: paneOpener(p as { source?: unknown; opened_by?: unknown }),
      opened_at: String(p.opened_at ?? ""),
      ...(rawMission ? { mission_id: rawMission } : {}),
      lease: { state: (lease.state as MinionPaneRow["lease"]["state"]) ?? "agent", holder: lease.holder ?? "", ...(lease.lease_id ? { lease_id: lease.lease_id } : {}) },
      ...(p.nav_error ? { nav_error: p.nav_error as MinionPaneRow["nav_error"] } : {}),
    };
  };
  // The minion page's own Open app for a desktop app. No browser pane is involved; the audit row (pane_opened) is written here
  // the way the controller writes it for a web pane, because a desktop window has no controller to do it.
  async function openDesktop(input: { desktop_app?: unknown; by?: string }): Promise<Awaited<ReturnType<MinionPaneHost["open"]>>> {
    const machine = d.machine?.() || "this machine";
    let a: Awaited<ReturnType<typeof startDesktopApp>>;
    try {
      a = await startDesktopApp(d.desktop?.(), input.desktop_app);
    } catch (err) {
      const e = err as { code?: unknown; message?: unknown };
      if (e?.code === "E_NOT_SUPPORTED") throw Object.assign(new Error(`Desktop apps are Windows only; ${machine} is not a Windows machine.`), { code: "E_NOT_SUPPORTED" });
      throw err;
    }
    const by = input.by?.trim() || "owner";
    const agentId = (await d.agent().catch(() => undefined)) || by;
    await d.core.call("ledger.append", {
      events: [{
        agent_id: agentId, kind: "pane_opened", sensitivity: "internal",
        payload: {
          mission_id: "", pane_id: a.pane_id, agent_id: agentId, task_id: "", reason: "owner_open_app", title: a.title, machine,
          app: `desktop:${a.desktop_app.toLowerCase()}`, desktop: true, window_title: a.window.title, window_process: a.window.process, by, source: "owner_open_app",
          note: `${by} started ${a.app} on ${machine}`,
        },
      }],
    });
    return a;
  }
  return {
    list: () =>
      d.panes
        .list()
        .filter((p) => typeof p.pane_id === "string" && !String(p.pane_id).startsWith("ext:"))
        .map(row)
        .sort((a, b) => b.opened_at.localeCompare(a.opened_at)),
    async open(input) {
      if (input.desktop_app !== undefined) return openDesktop(input);
      const v = validateAppUrl(input.url ?? "");
      if (!v.ok) throw Object.assign(new Error(v.message), { code: "E_BAD_REQUEST" });
      const agentId = await d.agent();
      if (!agentId) throw Object.assign(new Error("no agent on this machine"), { code: "E_UNAVAILABLE" });
      const title = input.title?.trim() || v.value.host;
      // This host only ever opens Trellis's own browser (the real-browser tab is the minion page's openRealTab), so the add-on's auto rule must not apply
      const opened = await d.panes.open({ agentId, url: v.value.url, stamp: { source: "owner_open_app", url: v.value.url, title, opened_by: OWNER_STAMP }, trellisOnly: true });
      return { pane_id: opened.pane.pane_id, url: v.value.url, title: opened.pane.title?.trim() || title };
    },
    async close(paneId) {
      if (isDesktopPaneId(paneId)) throw Object.assign(new Error(DESKTOP_CLOSE_MESSAGE), { code: "E_NOT_SUPPORTED" });
      await d.panes.close(paneId, "owner_close");
    },
    async lease(paneId, body) {
      const op = body.op;
      if (op !== "take_over" && op !== "hand_back" && op !== "pause" && op !== "resume_agent" && op !== "resume_human") {
        return { ok: false, error: "E_BAD_REQUEST" };
      }
      const req: LeaseRequest = {
        pane_id: paneId,
        op,
        login: "owner",
        role: "owner",
        ...(typeof body.note === "string" ? { note: body.note.slice(0, 2000) } : {}),
        ...(typeof body.lease_id === "string" && body.lease_id ? { lease_id: body.lease_id } : {}),
      };
      return (await d.panes.applyLease(req)) as Awaited<ReturnType<MinionPaneHost["lease"]>>;
    },
    async input(paneId, leaseId, body) {
      const pane = d.panes.get?.(paneId);
      if (!pane) return { ok: false, reason: "wrong_pane" };
      let entry = forwarders.get(paneId);
      if (!entry) {
        let humanStep = 0;
        entry = {
          seq: 0,
          fwd: new InputForwarder({
            cdp: pane.page,
            paneId,
            lease: () => pane.lease.state(),
            append: async (ev: HumanPaneAction) => {
              const res = await d.core.call<Array<{ event_id: string }>>("ledger.append", {
                events: [{ agent_id: pane.agentId, ...(pane.ev.sessionId ? { session_id: pane.ev.sessionId } : {}), kind: "pane_action", sensitivity: "internal", payload: ev }],
              });
              const event_id = Array.isArray(res) ? res[0]?.event_id : undefined;
              if (!event_id) throw new Error("ledger.append returned no event_id");
              return { event_id };
            },
            nextStep: () => {
              humanStep = Math.max(humanStep + 1, pane.actor.nextStep);
              return humanStep;
            },
            paneClock: pane.clock,
            onActivity: () => pane.lease.humanInput(),
          }),
        };
        forwarders.set(paneId, entry);
      }
      entry.seq += 1;
      const batch: InputBatch = { pane_id: paneId, lease_id: leaseId, login: "owner", seq: entry.seq, sent_at: now(), events: Array.isArray(body.events) ? (body.events as InputBatch["events"]) : [] };
      return entry.fwd.handle(batch);
    },
  };
}

/**
 * The tasks of this machine for the chat's note: the recorder's records (task.assign body, runner progress, block reason),
 * with the state the page's own task list shows (the tracker's list, the runner's live state) winning for a task both know.
 */
export async function minionWorkTasks(work: Pick<WorkRecorder, "tasks">, tracker: { tasks(): Promise<MinionTask[]> }, runner?: { state(taskId: string): MinionTask["state"] | undefined } | null): Promise<WorkTask[]> {
  const rec = work.tasks();
  const byId = new Map(rec.map((t) => [t.task_id, t]));
  for (const m of await tracker.tasks().catch(() => [] as MinionTask[])) {
    const have = byId.get(m.task_id);
    if (have) byId.set(m.task_id, { ...have, state: runner?.state(m.task_id) ?? have.state, title: have.title ?? m.title });
    else byId.set(m.task_id, { task_id: m.task_id, title: m.title, state: m.state, ...(m.mission_id ? { mission_id: m.mission_id } : {}), ...(m.assigned_at ? { assigned_at: m.assigned_at } : {}) });
  }
  return [...byId.values()];
}

/** Starts the loopback page server on a minion (aux.toml [minion_pages] enabled/port). Null when off or not startable. */
export async function wireMinionPages(w: MinionPagesWiring): Promise<{ handle: MinionPagesHandle; close(): Promise<void> } | null> {
  const auxToml = w.auxToml ?? loadAuxToml(w.configDir);
  const cfg = loadMinionPagesConfig(w.configDir, auxToml);
  if (!cfg.enabled || !w.stateDir) return null;
  const fleetAgent = auxToml.fleet.agent;
  const agent = async (): Promise<string | undefined> => fleetAgent || (await (await w.turns()).listAgents().catch(() => []))[0];
  const tracker = createTaskTracker({ port: w.port, state: (id) => w.runner?.state(id) });
  // The canvas box: the page's own pane host and the canvas routes fed by the local core's live frames.
  const paneHost = w.panes ? createMinionPaneHost({ panes: w.panes, core: w.port, agent, desktop: w.desktop ?? nodeDesktop, machine: () => os.hostname() }) : null;
  // ONE node id for the page's pane list and for the frames the page's canvas gets. It is remembered once fleet.status has
  // said it: a fleet.status that fails while the core link is down no longer turns the id into "local" (the list said "local" while
  // the frames carried the real id, so the page's stream matched nothing and stayed empty).
  let localId = "local";
  const nodeId = async (): Promise<string> => {
    const st = await w.port.call<{ node_id?: string }>("fleet.status", {}).catch(() => ({}) as { node_id?: string });
    if (st.node_id) localId = st.node_id;
    return localId;
  };
  // Frames come from the local pane controller: a minion core does not allow live.subscribe(frame) and never loops a
  // watch to itself. The socket bridge stays for a controller that cannot do it.
  const canvasCore = w.canvasCore ?? (w.panes?.canvasBridge ? (await nodeId(), w.panes.canvasBridge(() => localId)) : w.coreEndpoint ? new SocketCoreBridge(w.coreEndpoint) : null);
  const canvas = paneHost && canvasCore ? createCanvasRoutes({ core: canvasCore, configDir: w.configDir, singleNode: true }) : null;
  const endpoint = w.coreEndpoint ?? process.env.TRELLIS_CORE_SOCKET?.trim() ?? "";
  const modelsGet: ModelsGet | null = w.modelsGet ?? (endpoint ? egressModelsGet(endpoint) : null);
  const models = createModelsCatalog({
    get: modelsGet ?? (async () => { throw new Error("no core socket"); }),
    ...(w.stateDir ? { stateDir: w.stateDir } : {}),
  });
  const providerSetup = {
    async get(provider?: string) {
      const secrets = await w.port.call<Array<{ name?: string; revoked?: string | null }>>("secret.list", { scope: "node" }).catch(() => []);
      const active = new Set(secrets.filter((s) => typeof s?.name === "string" && !s.revoked).map((s) => s.name!));
      let name = (provider ?? "").trim();
      if (!name) {
        for (const s of active) {
          if (s.startsWith("provider.") && s.length > "provider.".length) {
            name = s.slice("provider.".length);
            break;
          }
        }
        if (!name) {
          const hit = PROVIDER_PRESETS.find((p) => active.has(p.id));
          if (hit) name = hit.id;
        }
      }
      const key_set = Boolean(name) && (active.has(`provider.${name}`) || active.has(name));
      const preset = name ? PROVIDER_PRESETS.find((p) => p.id === name) : undefined;
      return { provider: name, ...(preset ? { base_url: preset.base_url } : {}), key_set };
    },
    async post(body: Record<string, unknown>) {
      const payload: Record<string, unknown> = {
        provider: String(body.provider ?? ""),
        base_url: String(body.base_url ?? ""),
        api: String(body.api ?? ""),
        model: String(body.model ?? ""),
        key_header: String(body.key_header ?? ""),
        key_scheme: String(body.key_scheme ?? ""),
      };
      if (typeof body.key === "string" && body.key.trim() !== "") {
        payload.key = body.key.trim();
      }
      return w.port.call<{ ok: boolean; key_set: boolean }>("provider.setup", payload);
    },
  };
  // This machine's agent tool calls (ledger.read), Approve/Deny through the same ChatApprovals.decide as Agent Chat
  void nodeId().catch(() => {});
  const toolFeed = createToolFeed({
    read: (p) => Promise.resolve(w.port.call("ledger.read", p)) as never,
    ...(w.control ? { decide: (id: string, d: "approve" | "deny") => w.control!.approvals.decide(id, d) } : {}),
    node: () => localId,
    missionOf: observeMissionSessions((w.contextMeter as never) ?? nodeContextMeter()),
  });
  const stopFeed = toolFeed.start();
  // Agent Chat of this page carries a fresh note of this machine's mission work. Same task records as the page's task list
  // (the tracker's task.assign list and the runner's state), the runner's progress, findings from the ledger and the tool-call feed.
  const taskContext = createTaskContext({
    tasks: () => minionWorkTasks(w.work ?? machineWork, tracker, w.runner),
    findings: createFindingsFeed((p) => Promise.resolve(w.port.call("ledger.read", p)) as never),
    tools: (t) => toolFeed.list({ ...(t.mission_id ? { mission: t.mission_id } : {}), lite: true }).slice(-5).map((r) => `${r.tool} ${r.args_summary}`.trim() + ` (${r.state})`),
  });
  const addonContext = createAddonContextSniffer();
  // The same JEV watch the fleet's agent_turn has (one per node); the page chat and the add-on's side panel turns go through it
  const fastRoute = minionFastRoute({
    stateDir: w.stateDir,
    coreEndpoint: w.coreEndpoint,
    append: (kind, payload) => w.port.call("ledger.append", { events: [{ kind, payload, sensitivity: "internal" }] }),
    agent,
    panes: () => w.panes,
    fast: w.fast,
    onError: w.onError,
  });
  // A mission's chat on this page is a view of its session in this machine's ledger
  const missionLedger: MissionLedger = {
    read: (p) => Promise.resolve(w.port.call("ledger.read", p)) as never,
    append: (events) => Promise.resolve(w.port.call("ledger.append", { events })),
  };
  // Approve / deny words in a mission's chat of this page
  const missionWords = w.control ? createMinionMissionWords({ approvals: w.control.approvals, ledger: missionLedger, onError: w.onError }) : undefined;
  try {
    const chat = createMinionChat({
      stateDir: w.stateDir,
      ledger: missionLedger,
      turns: w.turns,
      agent,
      taskContext,
      fast: fastRoute,
      agentName: () => readAgentName(w.stateDir),
      browserStatus: w.browserExt?.status ? () => w.browserExt!.status!() : getRegisteredBrowserStatus,
      openInCanvas: (body) => openInPageCanvas(handle.port, body), // the page server below; no message arrives before it listens
      ...(w.control ? { ownerTurns: w.control.ownerTurns, approvals: w.control.approvals } : {}),
      // "explore" in this page's chat or the add-on's side panel is run by Kheira, like Agent Chat on the overlord
      explore: { session: nodeExploreSession, skillText: () => exploreSkillText(resolveAuxStateDir(w.stateDir)), incoming: (text) => addonContext.take(text) },
    });
    await chat.ready;
    const handle = await startMinionPages({
      port: cfg.port,
      stateDir: w.stateDir,
      configDir: w.configDir,
      join: joinFromFleetStatus(w.port),
      nous: nousFromFleetStatus(w.port),
      tasks: tracker.tasks,
      chat,
      contextMeter: w.contextMeter ?? nodeContextMeter(), // D5: the same meter api.ts feeds
      models,
      providerSetup,
      isolation: createIsolationController({ coreCall: (m, p) => w.port.call(m, p) }),
      ...(w.control ? { approvals: w.control.approvals } : {}),
      toolFeed,
      workLines: () => ((w.work as Pick<WorkRecorder, "tasks" | "lines"> | undefined) ?? machineWork).lines?.() ?? [], // R165: what this machine's runner says about its task, in Agent Chat of this page and the side panel
      // A chat per mission on this page: the missions come from this machine's tasks (the same merged list as the chat
      // note), each chat lists the overlord's orders + the runner's lines + outcomes of its mission, and a reply there steers its running task
      missionWork: () => minionWorkTasks(w.work ?? machineWork, tracker, w.runner),
      missionFeed: () => {
        const rec = (w.work as Pick<WorkRecorder, "tasks" | "lines" | "feed"> | undefined) ?? machineWork;
        const lines = rec.feed?.() ?? rec.lines?.() ?? [];
        const said = missionWords?.lines() ?? [];
        return said.length ? [...lines, ...said].sort((a, b) => a.at.localeCompare(b.at)) : lines;
      },
      steer: steerLocal,
      missionLedger,
      ...(w.browserExt ? { browserExt: w.browserExt } : {}),
      ...(paneHost && canvas ? { panesHost: paneHost, canvas, nodeId } : {}),
      // K21: the Keep / Drop / Save card of "use source code" on this machine (its chat on this page and in the add-on reads it here)
      restart: composeHttp(addonContext.handler, (req, res) => handleLearnReviewHttp(minionSourceChat().reviews, req, res), ...(missionWords ? [missionWords.handler] : []), createMinionAgentsHttp({ tasks: tracker.tasks, steer: steerLocal, login: () => "owner" }), createRestartHttpHandler({ coreCall: (m, p) => w.port.call(m, p), role: "minion" })),
      onError: w.onError,
    });
    return {
      handle,
      async close() {
        stopFeed();
        tracker.close();
        canvas?.close();
        await handle.close();
      },
    };
  } catch (err) {
    stopFeed();
    tracker.close();
    canvas?.close();
    w.onError(err); // a busy port must not stop the node
    return null;
  }
}
