// Agent runtime: the RPC facade of one agent process (turn.run, turn.steer, turn.btw, turn.cancel, model.set, session.warm,
// context.*). One pi-agent-core Agent per session, tools, ledger-first events, caps, usage/cost.
// Spec: docs/spec/03-architecture.md section 5.2 A3, docs/spec/05-design.md sections 2.2, 5.1, 6.1,
// schema/v1/aux-api.json, schema/v1/events.json, stories E04-S03, E04-S04, E06-S05, E06-S06, E20-S01, E20-S03, E20-S04.
// v1.2.0 N11 (research/v1.2/03-thermo-nuclear.md item 18): why a turn stops is one TurnStop (turn_stop.ts); the rest lives in
// session_store.ts (sessions, the pi Agent and its events, rebuild from the ledger), model_call.ts (stream, retry, fallback,
// budget), idle_capsule.ts (compaction, idle capsule, handover) and steer.ts (steer, btw, follow-ups).
// R200 F2 (docs/ux/v112/r200-chat-speed.md section 3, F2): the learned-skills note waits at most OWNER_SKILLS_NOTE_MS.
// R200 F4 (docs/ux/v112/r200-chat-speed.md section 3, F4): session.warm runs getOrCreateSession without a turn.
// T045 (spec 005 plan decisions 8, 9): escalation tools with runtime-built provenance (escalate.ts, untrusted.ts),
// and checkpoints before the first write of each turn (checkpoint-wiring.ts), stories E05-S06, E10-S06, E04-S05.
// T046: cron run mode (`trigger: "cron"`: no clarify, escalate never waits, final text returned, per-job model for that turn only).

import os from "node:os";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import { CoreError, type CoreClient } from "@trellis/aux-sdk";
import { ContextCompiler, budgetFor, SESSION_IDLE_MS, type RecallHit } from "@trellis/context";
import { createAgentFiles, learnedSkillsBlock, learnedSkillsFor, slashSkill, type Notes, type NotesApplyResult, type NotesOptions, type Skill, type SkillStore } from "@trellis/skills";
import {
  askOwnerToRun,
  createDefaultRegistry,
  createDelegateTaskTool,
  createExecuteCodeTool,
  createModelVisionBackend,
  missionTools,
  OWNER_ASK_WAIT_MS,
  ToolError,
  visionTools,
  type PaneToolHost,
  type PaneView,
  type Registry,
} from "@trellis/tools";
import { busCall, busTools } from "./bus-tools.ts";
import type { JsonRpcPeer } from "./bus.ts";
import { isGoAhead, ownerAsk } from "./carry_on.ts";
import { changeProposeTool } from "./change-tool.ts";
import { checkpointedRegistry, type BeforeWriteHook } from "./checkpoint-wiring.ts";
import { runDelegatedChildren } from "./delegate.ts";
import { DenialBreaker } from "./denial.ts";
import { HISTORY_DEGRADE_CHARS } from "./default_rules.ts";
import { classifyThrownError, DEFAULT_RETRY_BACKOFFS_MS } from "./errors.ts";
import { brokerCoreFrom, escalationTools, type BrokerCore } from "./escalate.ts";
import { makeCoreFetch } from "./fetch.ts";
import { armIdleCapsule, compactAtTurnEdge, handover, stopIdleCapsule } from "./idle_capsule.ts";
import { startMcp, type McpRuntimeHandle } from "./mcp_runtime.ts";
import { executeWithRetryAndFallback, noteBudgetStop, recallHits, startRecall, stillBudgetStopped, ZERO_USAGE, type BudgetStop } from "./model_call.ts";
import { buildTurnOutcome, textSkillRuns } from "./outcome.ts";
import { agentAppLearnTools, agentPaneTools } from "./pane-host.ts";
import { resolveProfile, type ResolvedProfile } from "./profile.ts";
import { recallTextOf } from "./recall_query.ts";
import { cleanReply } from "./reply_clean.ts";
import { isTrivialPrompt } from "./retrieval.ts";
import { assistantText } from "./review.ts";
import { checkpointerFor, getOrCreateSession, provenanceFor, provenanceTable, refreshSkillIndex, stopSession, type ActiveTurnState, type SessionEntry, type TurnTiming } from "./session_store.ts";
import { btwTurn, keepLateSteers, steerTurn, withFollowUps } from "./steer.ts";
import { armTurnStall, countStep, enterTurnWait, leaveTurnWait, limitsOf, stopPlan, stopTurn, touchTurnActivity, wallCap } from "./turn_stop.ts";
import { fenceFleetText, FLEET_TRIGGER, type ProvenanceTable } from "./untrusted.ts";
import { DEFAULT_MAX_CALLS_PER_TURN, effectiveTurnInputCap, resolveMaxOutput, resolveWindow } from "./model_table.ts";
import {
  parseExploreMark,
  resolveCatalogModel,
  toPiModel,
  type AgentProfile,
  type CatalogModel,
  type ModelSetParams,
  type TurnBtwParams,
  type TurnCancelParams,
  type TurnRunParams,
  type TurnRunResult,
  type TurnSteerParams,
  type TurnStopReason,
} from "./types.ts";
import { emptyTurnUsage, type UsageEventPayload } from "./usage.ts";

export { CRON_CLARIFY_REFUSAL, duplicateCallReason, sameCallEarlier, STALL_LIMIT_MS, STALL_STOP_TEXT } from "./turn_stop.ts";
export { TOOL_BUS_METHODS } from "./session_store.ts";
export { MAIN_LANE } from "./model_call.ts";

export interface AgentRuntimeOptions {
  agentId: string;
  workspace: string;
  home?: string;
  coreEndpoint: string;
  core: CoreClient;
  bus: JsonRpcPeer;
  profile: AgentProfile;
  catalog: CatalogModel[];
  retryBackoffsMs?: readonly number[];
  /** Idle time after a turn before the session capsule is made. Default 30 min (SESSION_IDLE_MS); tests shorten it. */
  idleCapsuleMs?: number;
  /**
   * v131d: history size (chars, estimateMessagesChars) from which every request's system prompt re-adds the tool-call
   * format reminder, because a long session degrades into writing tool calls as DSML text
   * (docs/101-v131d-dsml-tool-call-as-text.md). Default HISTORY_DEGRADE_CHARS (885,477); tests shorten it.
   */
  historyDegradeChars?: number;
  /** Sessions kept in memory at once (default MAX_SESSIONS_IN_MEMORY); the oldest idle one beyond it is evicted. */
  maxSessionsInMemory?: number;
  /**
   * How long after the wall time cap a turn may still take to wind down (the cap aborts its model and tool calls). Past it the
   * turn ends anyway, even when a call has not returned. Default WALL_GRACE_MS; tests shorten it.
   */
  wallGraceMs?: number;
  /** Core broker calls (escalate, escalation.status, blob.get). Defaults to the core client. */
  broker?: BrokerCore;
  /** Checkpoint hook per session. Defaults to a Checkpointer under `<home>/checkpoints`. */
  checkpointHook?: (sessionId: string) => BeforeWriteHook;
  /** A10 pane controller on this node (pane-host.ts, via the core); set only when the node has panes. */
  paneHost?: PaneToolHost;
  /** Aux state dir holding rules.md and welcome.json (default: TRELLIS_AUX_STATE, else the per-OS default). */
  stateDir?: string;
}

/**
 * The most the learned-skills note of the owner's pane may hold a chat turn
 * before the model call (ms). A slower pane list leaves the note out, as a failed one does.
 */
const OWNER_SKILLS_NOTE_MS = 300;

/**
 * At most this many sessions stay in memory. A session is its whole transcript, so the
 * one beyond the limit that was used longest ago and is idle is stopped like at shutdown (its ledger is
 * already saved: every message is appended as it happens); its next turn rebuilds it from the ledger, as after a restart.
 */
export const MAX_SESSIONS_IN_MEMORY = 8;

/** One 'mem' line at start and then every 5 minutes. */
export const MEM_LINE_MS = 5 * 60_000;

/** How long a turn may take to wind down after its wall time cap before it is ended anyway (default of wallGraceMs). */
export const WALL_GRACE_MS = 30_000;

/** The persona, then the owner's rules (R31: inside the frozen prefix, read once per session), then the role. */
export function buildSystemPrompt(profile: AgentProfile, rules = ""): string {
  const parts: string[] = [];
  if (profile.persona) parts.push(profile.persona);
  // The owner's default rules sit right after the persona, inside the frozen prefix (read once per session).
  if (rules) parts.push(rules);
  if (profile.role) parts.push(`Role: ${profile.role}`);
  return parts.length > 0 ? parts.join("\n\n") : "You are a helpful Kheira agent.";
}

/**
 * One `notes` file-user op sent to the machine's owner profile (bus owner.profile). null = write this agent's own copy:
 * the profile is not merged yet ({local: true}, the migrate_profile job has not run) or this node's aux-node has no such
 * method (an older aux-node). Any other error is the op's refusal, with its code (ToolError), as the local op would give.
 */
export async function ownerProfileWrite(bus: { request<R = unknown>(method: string, params: unknown): Promise<R> }, args: { action: string; text?: string; old_text?: string }): Promise<NotesApplyResult | null> {
  let r: (Partial<NotesApplyResult> & { local?: boolean }) | null;
  try {
    r = await busCall<(Partial<NotesApplyResult> & { local?: boolean }) | null>(bus, "owner.profile", args, 15_000);
  } catch (e) {
    const err = e as { code?: unknown; message?: unknown; data?: { code?: unknown } };
    const msg = typeof err?.message === "string" ? err.message : String(e);
    if (err?.code === -32601 || /^method\b.*\bnot found\b|method not found/i.test(msg)) return null;
    const code = typeof err?.code === "string" ? err.code : typeof err?.data?.code === "string" ? err.data.code : "";
    throw new ToolError(/^E_[A-Z_]+$/.test(code) ? code : "E_UNAVAILABLE", msg);
  }
  if (!r || r.local === true || typeof r.text !== "string") return null;
  return { text: r.text, changed: r.changed === true, chars: typeof r.chars === "number" ? r.chars : 0, limit: typeof r.limit === "number" ? r.limit : 0 };
}

/** The facade. Its fields are read by the modules named in the header (they take the runtime as `rt`). */
export class AgentRuntime {
  readonly agentId: string;
  readonly workspace: string;
  readonly home: string;
  readonly coreEndpoint: string;
  readonly stateDir?: string;
  readonly core: CoreClient;
  readonly broker: BrokerCore;
  readonly bus: JsonRpcPeer;
  readonly profile: AgentProfile;
  readonly resolved: ResolvedProfile;
  readonly catalog: CatalogModel[];
  readonly registry: Registry;
  /** R24 C1: the MCP servers of mcp.toml, connected after construction; closed in close(). */
  readonly mcp: McpRuntimeHandle;
  readonly skills: SkillStore;
  /** R125: the pane controller, to see which app the owner has open. */
  readonly paneHost?: PaneToolHost;
  readonly notes: Notes;
  readonly compiler: ContextCompiler;
  readonly retryBackoffsMs: readonly number[];
  readonly idleCapsuleMs: number;
  /** v131d: history size (chars) at which requests re-add the tool-call format reminder (HISTORY_DEGRADE_CHARS). */
  readonly historyDegradeChars: number;
  readonly wallGraceMs: number;
  /** R181: follow-ups of a session dropped after a hard wall stop, handed to the fresh session built for its next turn. */
  readonly carriedFollowUps = new Map<string, Array<{ text: string; by: string }>>();
  /** R82-C1: timing of the running turns, by turn id. */
  readonly turnTimings = new Map<string, TurnTiming>();
  /** C4: the `usage` payloads appended with each running turn id (every lane), summed into its turn_outcome. */
  readonly turnUsageCalls = new Map<string, UsageEventPayload[]>();
  /** C4: turn_outcome appends still in flight; close() lets them finish so a shutdown never drops one. */
  readonly pendingOutcomes = new Set<Promise<void>>();
  defaultModel: CatalogModel;
  readonly sessions = new Map<string, SessionEntry>();
  /** R200 F4: deduplicates concurrent session builds (e.g. session.warm followed closely by turn.run). */
  readonly pendingSessions = new Map<string, Promise<SessionEntry>>();
  closed = false;
  /** v1.2.0 M7: the limit and the count of sessions evicted since start (the 'mem' line shows both). */
  readonly maxSessions: number;
  evictions = 0;
  /** v1.2.0 M7: an eviction still ending its session; a turn for that id waits for it so the new session is not ended by the old one. */
  readonly evicting = new Map<string, Promise<void>>();
  private memTimer?: NodeJS.Timeout;
  private memCpuAt = { cpu: 0, at: 0 };
  readonly provenanceTables = new Map<string, ProvenanceTable>();
  readonly checkpointers = new Map<string, BeforeWriteHook>();
  readonly checkpointHook?: (sessionId: string) => BeforeWriteHook;
  readonly childSessions = new Set<string>();
  /** Budget stop from the core (E_CAP_REACHED); `afterSeq` is the ledger seq of its guard_notice. */
  budgetStopped?: BudgetStop & { afterSeq: number; at: Date };
  /** Budget warnings already noticed, one per period. */
  readonly budgetWarned = new Set<string>();

  constructor(opts: AgentRuntimeOptions) {
    this.agentId = opts.agentId;
    this.workspace = opts.workspace;
    this.home = opts.home ?? os.homedir();
    this.coreEndpoint = opts.coreEndpoint;
    this.stateDir = opts.stateDir;
    this.core = opts.core;
    this.broker = opts.broker ?? brokerCoreFrom(this.core);
    this.bus = opts.bus;
    this.profile = opts.profile;
    this.resolved = resolveProfile(opts.profile);
    this.catalog = opts.catalog;
    this.paneHost = opts.paneHost;
    this.checkpointHook = opts.checkpointHook;
    this.registry = checkpointedRegistry(createDefaultRegistry(), (ctx) => checkpointerFor(this, ctx.sessionId));
    this.retryBackoffsMs = opts.retryBackoffsMs ?? DEFAULT_RETRY_BACKOFFS_MS;
    this.idleCapsuleMs = opts.idleCapsuleMs ?? SESSION_IDLE_MS;
    this.historyDegradeChars = opts.historyDegradeChars ?? HISTORY_DEGRADE_CHARS;
    this.wallGraceMs = opts.wallGraceMs ?? WALL_GRACE_MS;
    this.maxSessions = Math.max(1, opts.maxSessionsInMemory ?? MAX_SESSIONS_IN_MEMORY);

    const initialModel = resolveCatalogModel(this.catalog, this.profile.model) ?? this.catalog[0];
    if (!initialModel) {
      throw new Error(`agent ${this.agentId}: profile model ${this.profile.model} not found in catalog`);
    }
    this.defaultModel = initialModel;

    // `notes` file user goes to the machine's one owner profile (one
    // owner.profile bus call, aux-node runs the same Notes op on <state>/owner/USER.md). createAgentFiles hands its options to
    // `new Notes` unchanged, so userWrite reaches Notes through them.
    const filesOpts: Parameters<typeof createAgentFiles>[0] & Pick<NotesOptions, "userWrite"> = {
      userWrite: (args) => ownerProfileWrite(this.bus, args),
      home: this.home,
      append: async (events) => {
        await this.core.ledgerAppend(
          events.map((ev) => ({ kind: ev.kind, agent_id: this.agentId, session_id: null, turn_id: null, sensitivity: ev.sensitivity, payload: ev.payload })),
        );
      },
      enabled: this.resolved.skills,
      budgets: this.resolved.notes,
      sourceEventIds: (ctx) => {
        const id = this.userMsgIdOf(ctx?.sessionId);
        return id ? [id] : [];
      },
    };
    const files = createAgentFiles(filesOpts);
    this.skills = files.skills;
    this.notes = files.notes;

    for (const tool of [
      ...busTools({ bus: this.bus, currentUserMsgId: (sessionId) => this.userMsgIdOf(sessionId) }),
      ...files.tools,
      ...escalationTools({
        core: this.broker,
        provenance: (sessionId) => provenanceFor(this, sessionId),
        unattended: (sessionId) => this.sessions.get(sessionId)?.activeTurn?.unattended === true,
      }),
      ...agentPaneTools(opts.paneHost),
      ...agentAppLearnTools(opts.paneHost),
      ...missionTools(() => opts.paneHost),
      changeProposeTool({ bus: this.bus, skillsDir: () => this.skills.dir }),
      createExecuteCodeTool({
        callTool: async (name, args, ctx, signal) => {
          const res = await this.registry.runTool(name, args, { ...ctx, toolCallId: `${ctx.toolCallId}:exec` }, signal);
          const txt = res.content.map((b) => ("text" in b ? b.text : "")).join("\n");
          return { text: txt, isError: res.isError === true };
        },
      }),
      createDelegateTaskTool({
        depthOf: (ctx) => (this.childSessions.has(ctx.sessionId) ? 1 : 0),
        runChildren: (tasks, runOpts) => {
          const active = this.sessions.get(runOpts.ctx.sessionId)?.activeTurn;
          if (!active) throw new Error("delegate_task requires an active parent turn");
          return runDelegatedChildren(
            {
              coreEndpoint: this.coreEndpoint,
              registry: this.registry,
              parentToolsets: this.resolved.toolsets,
              model: active.effectiveModel,
              caps: this.profile.caps,
              parentTurn: {
                turnId: active.turnId,
                sessionId: active.sessionId,
                startedAt: active.startedAt,
                wallS: active.wallS,
                abortController: active.abortController,
                turnUsage: active.turnUsage,
                addChildUsage: (u) => {
                  active.childInput += u.input;
                },
                childAborts: active.childAborts,
                // R125: a child's steps are the parent turn's steps, with the same limit, carry-on and free waits
                stepLimit: () => limitsOf(this, active).steps,
                getToolCallsStarted: () => active.toolCallsStarted,
                countStep: () => countStep(this, active),
                setCapHit: (c) => stopTurn(active, { kind: "cap", ...c }),
              },
              childSessions: this.childSessions,
              appendLedger: (kind, payload, sid, tid) => this.appendLedger(kind, payload, sid, tid),
              emitBusEvent: (sid, tid, type, data, ledgerId) => this.emitBusEvent(sid, tid, type, data, ledgerId),
            },
            tasks,
            runOpts,
          );
        },
      }),
    ]) {
      this.registry.register(tool);
    }

    // vision_analyze (agent's own model if it takes images, else a vision model from models.toml; every call
    // through the core egress) and the MCP servers of mcp.toml (mcp__<server>__<tool>; a dead server is skipped).
    const paneHost = opts.paneHost;
    const visionBackend = createModelVisionBackend({
      catalog: () => this.catalog,
      agentModel: () => this.defaultModel,
      fetchFor: (m) => makeCoreFetch(this.coreEndpoint, m.egress_profile || m.provider, "model") as never,
      ...(paneHost
        ? {
            screenshot: async (paneId, agentId, signal) => {
              let view: { ok?: boolean; error?: { code?: string; message?: string }; screenshot?: { media_type?: string; base64?: string } };
              try {
                view = (await paneHost.act(paneId, agentId, { kind: "screenshot" }, { intent: "look at the pane", signal })) as typeof view;
              } catch (e) {
                if ((e as { code?: string })?.code === "E_NOT_FOUND") return null;
                throw e;
              }
              if (view.ok === false) {
                if (view.error?.code === "E_NOT_FOUND" || view.error?.code === "pane_not_found") return null;
                throw new ToolError("E_UPSTREAM", view.error?.message ?? "pane screenshot failed");
              }
              const shot = view.screenshot;
              if (!shot?.base64 || !shot.media_type) throw new ToolError("E_UNAVAILABLE", "this node's pane controller does not return screenshot bytes yet; give a file path or an https URL");
              return { mediaType: shot.media_type, base64: shot.base64 };
            },
          }
        : {}),
    });
    for (const tool of visionTools(() => visionBackend)) this.registry.register(tool);
    this.mcp = startMcp(this.registry, this.profile.mcp_servers, {
      onWarn: (msg) => console.error(`[trellis-agent] ${this.agentId}: ${msg}`),
    });

    this.compiler = new ContextCompiler({
      budget: this.budgetOf(this.defaultModel),
      tail_floor: this.resolved.context.tail_floor,
      retrieval: this.resolved.context.retrieval,
      tool_result_blob_tokens: this.resolved.context.tool_result_blob_tokens,
    });

    this.bus.onRequest((method, params) => this.handleBusRequest(method, params));
  }

  /** B2: the user message the session's running turn answers, else its last one (remember / notes source it). */
  private userMsgIdOf(sessionId: string | undefined): string | undefined {
    const sess = sessionId ? this.sessions.get(sessionId) : undefined;
    return sess?.activeTurn?.userMsgEventId ?? sess?.lastUserMsgEventId;
  }

  /** The model's real window: the catalog value, else the model table, else the safe default (never 0). */
  windowOf(model: CatalogModel): number {
    return resolveWindow({ id: model.id, explicit: model.context_window });
  }

  /**
   * Working budget B for a model: 70% of (its real window minus a reply reserve), under the profile's
   * budget_cap (none by default). Compaction triggers at B.
   */
  budgetOf(model: CatalogModel): number {
    const window = this.windowOf(model);
    const reserve = Math.min(resolveMaxOutput({ id: model.id, explicit: model.max_output }), Math.floor(window * 0.25));
    return budgetFor(window, this.resolved.context.budget_ratio, this.resolved.context.budget_cap, reserve);
  }

  /** Per-turn input-token maximum for a model: 0.70 x window x max model calls per turn, unless the owner set a bigger value. */
  turnInputCapOf(model: CatalogModel): number {
    const caps = this.profile.caps;
    return effectiveTurnInputCap(caps?.input_tokens, this.windowOf(model), caps?.turns ?? DEFAULT_MAX_CALLS_PER_TURN);
  }

  /** D5: the default model's numbers with used 0, for a meter read before any session or call exists. */
  defaultContextUsage(): { used: number; budget: number; window: number; model: string } {
    return { used: 0, budget: this.budgetOf(this.defaultModel), window: this.windowOf(this.defaultModel), model: this.defaultModel.id };
  }

  /** D5: publishes context_usage {used, budget, window, model, mission_id?} for the turn's session (agent and session_id ride the bus event). */
  emitContextUsage(session: SessionEntry, turn: ActiveTurnState): void {
    const cu = this.contextUsage(turn.sessionId);
    if (!cu) return;
    const missionId = session.toolCtxState.mission?.mission_id;
    this.emitBusEvent(turn.sessionId, turn.turnId, "context_usage", { ...cu, ...(missionId ? { mission_id: missionId } : {}) });
  }

  /** Context meter: tokens in the live view, B, the window and the model of the session (the next model call's). */
  contextUsage(sessionId: string): { used: number; budget: number; window: number; model: string } | undefined {
    const s = this.sessions.get(sessionId);
    if (!s) return undefined;
    const model = s.activeTurn?.effectiveModel ?? s.sessionModelOverride ?? this.defaultModel;
    return { used: this.compiler.liveTokens(s.ctxState), budget: this.budgetOf(model), window: this.windowOf(model), model: model.id };
  }

  /**
   * D14: asks the owner to OK one terminal command. The chat lives in the node process, so the request, the state
   * changes and a decision made on the node itself (a minion page) travel over the agent bus (exec_approval.*);
   * an older node without them still works: the core escalation is decided through the canvas route.
   */
  askOwnerToRun(sessionId: string, r: { command: string; workspace: string; signal?: AbortSignal }): Promise<{ approved: boolean; message?: string }> {
    const bus = this.bus;
    const turn = this.sessions.get(sessionId)?.activeTurn;
    enterTurnWait(turn);
    return askOwnerToRun(
      {
        call: (m, p, t) => this.broker.call(m, p, t),
        notice: (n) => {
          busCall(bus, "exec_approval.notice", { ...n, agent: this.agentId }, 5_000).catch(() => {});
        },
        watch: (id) => {
          const done = busCall<{ decision?: "approve" | "deny" | null }>(bus, "exec_approval.watch", { request_id: id, wait_ms: OWNER_ASK_WAIT_MS }, OWNER_ASK_WAIT_MS + 10_000)
            .then((x) => x?.decision ?? null)
            .catch(() => null)
            .then((d) => (d === "approve" || d === "deny" ? d : new Promise<never>(() => {})));
          return {
            done,
            stop: () => {
              busCall(bus, "exec_approval.unwatch", { request_id: id }, 5_000).catch(() => {});
            },
          };
        },
      },
      { command: r.command, agentId: this.agentId, sessionId, workspace: r.workspace, ...(r.signal ? { signal: r.signal } : {}) },
    ).finally(() => leaveTurnWait(turn));
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    if (this.memTimer) clearInterval(this.memTimer);
    this.pendingSessions.clear();
    if (this.pendingOutcomes.size > 0) {
      // Let the outcome records in flight land, but never hold a shutdown for long on a stuck core
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.allSettled([...this.pendingOutcomes]),
        new Promise<void>((r) => {
          timer = setTimeout(r, 2_000);
          timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }
    await Promise.allSettled([...this.evicting.values()]);
    for (const session of this.sessions.values()) await stopSession(this, session);
    this.sessions.clear();
    this.provenanceTables.clear();
    this.checkpointers.clear();
    await this.mcp.close();
  }

  /** v1.2.0 M7: what the 'mem' line says about the sessions. */
  memStats(): { sessions_in_memory: number; evictions: number } {
    return { sessions_in_memory: this.sessions.size, evictions: this.evictions };
  }

  /** One 'mem' info line (same shape in trellisd, aux-node and agent-runtime; numbers only, no owner text). */
  logMem(): void {
    const mb = (n: number): number => Math.round((n / 1_048_576) * 10) / 10;
    const m = process.memoryUsage();
    const cpu = process.cpuUsage();
    const cpuUs = cpu.user + cpu.system;
    const now = Date.now();
    // the first line covers the whole life of the process so far
    const windowMs = this.memCpuAt.at > 0 ? now - this.memCpuAt.at : process.uptime() * 1000;
    const cpuPct = windowMs > 0 ? Math.round(((cpuUs - this.memCpuAt.cpu) / 1000 / windowMs) * 1000) / 10 : 0;
    this.memCpuAt = { cpu: cpuUs, at: now };
    console.error(
      JSON.stringify({
        level: "info",
        msg: "mem",
        proc: "agent-runtime",
        rss_mb: mb(m.rss),
        heap_mb: mb(m.heapUsed),
        sys_mb: mb(m.heapTotal + m.external),
        cpu_pct: Math.max(0, cpuPct),
        agent: this.agentId,
        ...this.memStats(),
      }),
    );
  }

  /** The 'mem' line once now and then every intervalMs (default 5 min); stops in close(). */
  startMemLog(intervalMs: number = MEM_LINE_MS): void {
    if (this.memTimer || this.closed) return;
    this.logMem();
    this.memTimer = setInterval(() => this.logMem(), intervalMs);
    this.memTimer.unref();
  }

  private async handleBusRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "turn.run":
        return this.runTurn(params as unknown as TurnRunParams);
      case "session.warm":
        return this.warmSession(params as { session_id?: string });
      case "turn.cancel":
        return this.cancelTurn(params as unknown as TurnCancelParams);
      case "turn.steer":
        return this.steerTurn(params as unknown as TurnSteerParams);
      case "turn.btw":
        return this.btwTurn(params as unknown as TurnBtwParams);
      case "model.set":
        return this.setModel(params as unknown as ModelSetParams);
      case "skills.list":
        return { skills: await this.skills.rows() };
      case "context.handover":
        return handover(this, params);
      case "context.usage": {
        const sid = typeof params.session_id === "string" ? params.session_id : "";
        return (sid ? this.contextUsage(sid) : undefined) ?? this.defaultContextUsage();
      }
      default:
        throw new CoreError({ code: "E_NOT_FOUND", message: `unknown bus method ${method}` });
    }
  }

  emitBusEvent(sessionId: string, turnId: string, type: string, data: Record<string, unknown>, ledgerEventId?: string): void {
    this.bus.notify("event", { agent: this.agentId, session_id: sessionId, turn_id: turnId, type, ...(ledgerEventId ? { ledger_event_id: ledgerEventId } : {}), data });
  }

  async appendLedgerReceipt(kind: string, payload: unknown, sessionId?: string | null, turnId?: string | null): Promise<{ event_id: string; seq: number }> {
    const timing = turnId ? this.turnTimings.get(turnId) : undefined;
    const t0 = timing ? performance.now() : 0;
    let receipts: Awaited<ReturnType<CoreClient["ledgerAppend"]>>;
    try {
      receipts = await this.core.ledgerAppend([{ kind, agent_id: this.agentId, session_id: sessionId ?? null, turn_id: turnId ?? null, sensitivity: "internal", payload }]);
    } finally {
      if (timing) timing.ledgerMs += performance.now() - t0;
    }
    if (kind === "usage" && turnId) this.turnUsageCalls.get(turnId)?.push(payload as UsageEventPayload);
    return { event_id: receipts[0]?.event_id ?? "", seq: receipts[0]?.seq ?? 0 };
  }

  async appendLedger(kind: string, payload: unknown, sessionId?: string | null, turnId?: string | null): Promise<string> {
    return (await this.appendLedgerReceipt(kind, payload, sessionId, turnId)).event_id;
  }

  /** A guard_notice of the turn: ledger first, then the bus event (`extra` rides the bus event only). */
  async guardNotice(turn: { sessionId: string; turnId: string }, payload: object, extra: Record<string, unknown> = {}): Promise<{ event_id: string; seq: number }> {
    const receipt = await this.appendLedgerReceipt("guard_notice", payload, turn.sessionId, turn.turnId);
    this.emitBusEvent(turn.sessionId, turn.turnId, "guard_notice", { ...payload, ...extra }, receipt.event_id);
    return receipt;
  }

  /** Rebuilds and caches the session from the ledger without running a turn. */
  async warmSession(params: { session_id?: string }): Promise<{ ok: boolean }> {
    if (!params?.session_id || typeof params.session_id !== "string") {
      throw new CoreError({ code: "E_BAD_REQUEST", message: "session.warm requires session_id" });
    }
    await getOrCreateSession(this, params.session_id);
    return { ok: true };
  }

  async runTurn(params: TurnRunParams): Promise<TurnRunResult> {
    if (!params.session_id || !params.turn_id || typeof params.text !== "string") {
      throw new CoreError({ code: "E_BAD_REQUEST", message: "turn.run requires session_id, turn_id, and text" });
    }

    const sessionStart = performance.now();
    const session = await getOrCreateSession(this, params.session_id, params.mission);
    const sessionMs = performance.now() - sessionStart;
    session.toolCtxState.mission = params.mission;
    if (session.activeTurn) {
      throw new CoreError({ code: "E_CONFLICT", message: `turn already running for session ${params.session_id}` });
    }

    const unattended = params.trigger === "cron";
    const savedOverride = session.sessionModelOverride;
    let effectiveModel = session.sessionModelOverride ?? this.defaultModel;
    if (params.model !== undefined && params.model !== "") {
      const override = resolveCatalogModel(this.catalog, params.model);
      if (!override) throw new CoreError({ code: "E_NOT_FOUND", message: `unknown model ${params.model}` });
      effectiveModel = override;
    }
    session.agent.state.model = toPiModel(effectiveModel);

    const explore = parseExploreMark(params.text);
    const turn: ActiveTurnState = {
      turnId: params.turn_id,
      sessionId: params.session_id,
      startedAt: Date.now(),
      // A turn.run wall_s (a mission task sizes it to its steps) wins over the profile's flat caps.wall_s.
      wallS: typeof params.wall_s === "number" && Number.isFinite(params.wall_s) ? params.wall_s : this.profile.caps?.wall_s,
      ...(explore ? { explore } : {}),
      abortController: new AbortController(),
      abortAll: () => {
        turn.abortController.abort();
        for (const abortChild of turn.childAborts) abortChild();
        session.agent.abort();
      },
      effectiveModel,
      turnsUsed: 0,
      toolCallsStarted: 0,
      ownerChat: !unattended && !params.mission && params.trigger !== FLEET_TRIGGER,
      ask: "",
      stillWorkingSaid: false,
      turnUsage: emptyTurnUsage(),
      childInput: 0,
      sentAgentStart: false,
      lastEstimatedInputChars: 0,
      toolReceipts: new Map(),
      userText: params.text,
      digestTools: [],
      steers: [],
      childAborts: new Set(),
      recallIds: [],
      ...(params.mission ? { mission: { mission_id: params.mission.mission_id, task_id: params.mission.task_id } } : {}),
      skillViewArgs: new Map(),
      skillViews: [],
      unattended,
      denials: new DenialBreaker(this.resolved.context.denial_breaker),
      noVisionAnswers: 0,
      visionBlocked: 0,
    };

    if (turn.ownerChat) {
      const ask = ownerAsk(params.text);
      turn.ask = isGoAhead(ask) && session.lastAsk ? session.lastAsk : ask;
      session.lastAsk = turn.ask;
    }

    session.activeTurn = turn;
    const timing: TurnTiming = { startedAt: sessionStart, sessionMs, modelMs: [], toolsMs: 0, ledgerMs: 0 };
    this.turnTimings.set(turn.turnId, timing);
    this.turnUsageCalls.set(turn.turnId, []);
    // R82-C1: the owner wrote, so the idle capsule is not wanted any more: no timer, and a summary still running is dropped.
    const idleRun = stopIdleCapsule(session);
    session.toolCtxState.turnId = params.turn_id;
    session.toolCtxState.onGuardNotice = (notice) => {
      session.toolCtxState.pendingGuardPromises.push(this.guardNotice(turn, notice).then(() => undefined));
    };

    // R181: wall_s + a short grace always ends the turn, even when a model or tool call has not returned (on v1.0.18 a turn hung
    // 12.5 min on stalled model calls past its 600 s cap, and every later message of the chat was refused meanwhile)
    let wallTimer: NodeJS.Timeout | undefined;
    let hardTimer: NodeJS.Timeout | undefined;
    let hardStop: Promise<"hard"> | undefined;
    let hardStopped = false;
    const wallS = turn.wallS;
    if (wallS !== undefined && wallS > 0) {
      wallTimer = setTimeout(() => {
        stopTurn(turn, wallCap(wallS));
        turn.abortAll();
      }, wallS * 1000);
      wallTimer.unref();
      hardStop = new Promise<"hard">((resolve) => {
        hardTimer = setTimeout(() => resolve("hard"), wallS * 1000 + this.wallGraceMs);
        hardTimer.unref();
      });
    }
    const stall = armTurnStall(session.agent, turn, this.wallGraceMs);

    try {
      const work = (async (): Promise<void> => {
        // A capsule that is already being written finishes first (a moment); one still waiting for its summary is dropped.
        if (idleRun?.committing) await idleRun.done;
        // B follows the model this turn starts on (a per-turn model or an earlier fallback changed it).
        this.compiler.setBudget(this.budgetOf(turn.effectiveModel));
        if (session.lastTurnEndedAt !== undefined) await compactAtTurnEdge(this, session, turn.turnId, Math.max(0, Date.now() - session.lastTurnEndedAt), "T2");
        const activeSkills = await this.skills.list();
        await refreshSkillIndex(this, session, activeSkills);

        // Name the learned skills of the app on the owner's pane, so a fitting one is run before hand work.
        if (turn.ownerChat) {
          // Within OWNER_SKILLS_NOTE_MS (ownerAppSkillsNote never throws; a late note is dropped)
          let noteTimer: NodeJS.Timeout | undefined;
          const note = await Promise.race([
            this.ownerAppSkillsNote(activeSkills),
            new Promise<string>((res) => (noteTimer = setTimeout(() => res(""), OWNER_SKILLS_NOTE_MS))),
          ]).finally(() => clearTimeout(noteTimer));
          if (note) this.compiler.addContext(session.ctxState, note);
        }

        // Text from another agent or node is data: fenced, never a slash command, never trusted provenance.
        const fromFleet = params.trigger === FLEET_TRIGGER;
        const slash = fromFleet ? undefined : await slashSkill(params.text, activeSkills);
        if (slash) {
          void this.skills.recordUse(slash.skill); // B2: usage count for the skill index
          turn.slashSkill = slash.skill;
        }
        const promptText = withFollowUps(session, fromFleet ? fenceFleetText(params.text) : slash ? slash.text : params.text);

        // Recall looks at the owner's own words (recall_text), not
        // the rules a chat wraps around them, runs while user_msg is written, and is dropped after RECALL_LIMIT_MS.
        // The recall plan is rules only (recall_query.ts): a follow-up also searches with the
        // previous user text head, past episodes (capsules) are allowed and capped, a date in the prompt boosts that
        // day. No model call in the turn for recall.
        const recallText = recallTextOf(params);
        const recalling = isTrivialPrompt(recallText) ? undefined : startRecall(this, recallText, session.lastUserText, turn.sessionId, timing);

        // Ledger first: user_msg before any bus event or model call
        const content = [{ type: "text", text: promptText }];
        const skill = slash ? { skill: slash.skill } : {};
        const userReceipt = await this.appendLedgerReceipt(
          "user_msg",
          { content, model: turn.effectiveModel.id, ...skill, ...(fromFleet ? { trigger: FLEET_TRIGGER } : {}) },
          turn.sessionId,
          turn.turnId,
        );
        turn.userMsgEventId = userReceipt.event_id;
        session.lastUserMsgEventId = userReceipt.event_id;
        if (fromFleet) provenanceTable(this, turn.sessionId).register(userReceipt.event_id, FLEET_TRIGGER);
        session.lastTurnId = turn.turnId;
        session.viewSeq = Math.max(session.viewSeq + 1, userReceipt.seq);
        await this.compiler.ingest(session.ctxState, {
          event_id: userReceipt.event_id,
          seq: session.viewSeq,
          kind: "user_msg",
          session_id: turn.sessionId,
          turn_id: turn.turnId,
          ts: new Date().toISOString(),
          payload: { content, ...skill },
        });

        // Budget stop: fail fast with the same line, without calling the model.
        if (await stillBudgetStopped(this)) {
          const b = this.budgetStopped!;
          stopTurn(turn, { kind: "budget", period: b.period, ...(b.budget ? { budget: b.budget } : {}), line: b.line, fresh: false });
          return;
        }

        let retrieval: RecallHit[] | undefined;
        if (recalling) {
          session.lastUserText = recallText;
          retrieval = await recallHits(this, session, turn, await recalling);
        }
        turn.currentTurnInput = { turn_id: turn.turnId, text: promptText, ...(retrieval ? { retrieval } : {}), timestamp: 0 };

        // Immediate cap checks before invoking model
        const caps = this.profile.caps;
        if (caps?.turns !== undefined && caps.turns <= 0) stopTurn(turn, { kind: "cap", reason: "turn_cap", detail: `turns cap (${caps.turns}) reached` });
        else if (turn.wallS !== undefined && turn.wallS <= 0) stopTurn(turn, wallCap(turn.wallS));
        // a cancel that came before the first call still ends the pre time here (executeWithRetryAndFallback returns at once)
        if (turn.stop?.kind !== "cap") {
          timing.preEndedAt = performance.now();
          touchTurnActivity(turn);
          await executeWithRetryAndFallback(this, session, turn, promptText);
        }
      })();

      const outcome = await Promise.race([work.then(() => "done" as const), stall.hardStop, ...(hardStop ? [hardStop] : [])]);
      if (outcome === "hard") {
        // The cap's abort did not end the turn within the grace: end it now. The call that still hangs may finish later; its
        // events are dropped (no active turn) and the session's next turn starts on a fresh agent rebuilt from the ledger.
        hardStopped = true;
        void work.catch(() => undefined);
        if (turn.stop?.kind !== "stall") stopTurn(turn, wallCap(wallS));
        turn.abortAll();
        console.error(`[agent] turn ${turn.turnId} of session ${turn.sessionId}: a call did not return ${Math.round(this.wallGraceMs / 1000)} s after the stop; the turn ends without it`);
      }

      return await this.finalizeTurn(session, turn);
    } catch (err) {
      this.emitBusEvent(turn.sessionId, turn.turnId, "error", classifyThrownError(err));
      this.emitBusEvent(turn.sessionId, turn.turnId, "turn_end", { stop_reason: "error", usage: turn.turnUsage });
      this.recordOutcome(turn, "error"); // C4: a turn that threw has its outcome record too
      return { stop_reason: "error", usage: turn.turnUsage };
    } finally {
      stall.stop();
      if (wallTimer) clearTimeout(wallTimer);
      if (hardTimer) clearTimeout(hardTimer);
      session.toolCtxState.onGuardNotice = undefined;
      session.activeTurn = undefined;
      keepLateSteers(this, session);
      session.lastTurnEndedAt = Date.now();
      if (hardStopped && this.sessions.get(session.sessionId) === session) {
        // The old agent may still hold the hung call (pi Agent runs one prompt at a time): the next turn gets a fresh one
        this.sessions.delete(session.sessionId);
        if (session.followUps.length > 0) this.carriedFollowUps.set(session.sessionId, session.followUps.splice(0));
      }
      this.logTurnTiming(turn, timing);
      this.turnTimings.delete(turn.turnId);
      this.turnUsageCalls.delete(turn.turnId);
      if (unattended) {
        // The per-job model (and any fallback made during the job) holds for this turn only.
        session.sessionModelOverride = savedOverride;
        session.agent.state.model = toPiModel(savedOverride ?? this.defaultModel);
      } else {
        armIdleCapsule(this, session);
      }
    }
  }

  /**
   * The learned skills of the app(s) on the owner's pane: the panes shown in a canvas, else the ones the owner opened
   * or attached. "" without panes, without a matching skill, or when the pane list cannot be read (the turn goes on).
   */
  private async ownerAppSkillsNote(skills: Skill[]): Promise<string> {
    if (!this.paneHost || !skills.some((s) => s.frontmatter["learned"] === true)) return "";
    try {
      const panes = (await this.paneHost.list(this.agentId)) as Array<PaneView & { stamp?: Record<string, string> }>;
      const shown = panes.filter((p) => [p.in_canvas, p.stamp?.in_canvas].some((c) => c === "main" || c === "second"));
      const owners = shown.length > 0 ? shown : panes.filter((p) => [p.source, p.stamp?.source].some((s) => s === "owner_open_app" || s === "browser_ext"));
      const notes = new Map<string, string>();
      for (const p of owners) {
        const rows = await learnedSkillsFor(skills, p.url);
        if (rows.length === 0) continue;
        const host = new URL(p.url).host;
        notes.set(host, learnedSkillsBlock(rows, host));
        if (notes.size === 2) break; // the two canvases
      }
      return [...notes.values()].join("\n\n");
    } catch (err) {
      console.error(JSON.stringify({ level: "warn", msg: "learned skills not listed", agent: this.agentId, detail: err instanceof Error ? err.message : String(err) }));
      return "";
    }
  }

  /**
   * One `turn_outcome` per turn, built from what the turn already holds (outcome.ts,
   * pure) and appended on a later tick, after turn_end was sent. The reply never waits for it; a failed append is only logged.
   * The late owner_signal is not done here: it is a background job using outcome.ts ownerSignalUpdate.
   * The turn's text skill runs (design 5.1 'Hooks') ride the same append, with the model the turn ended on.
   */
  private recordOutcome(turn: ActiveTurnState, stopReason: TurnStopReason): void {
    const usage = this.turnUsageCalls.get(turn.turnId) ?? [];
    const ms = Date.now() - turn.startedAt;
    const row = { agent_id: this.agentId, session_id: turn.sessionId, turn_id: turn.turnId, sensitivity: "internal" as const };
    const p: Promise<void> = new Promise<void>((resolve) => setImmediate(resolve))
      .then(() => {
        const payload = buildTurnOutcome({
          turnId: turn.turnId,
          sessionId: turn.sessionId,
          agentId: this.agentId,
          ...(turn.mission ? { mission: turn.mission } : {}),
          userText: turn.userText,
          stopReason,
          tools: turn.digestTools,
          steers: turn.steers,
          assistantText: turn.lastAssistantText ?? assistantText(turn.lastAssistantMsg),
          usage,
          recallIds: turn.recallIds,
          toolCalls: turn.skillViews,
          ...(turn.slashSkill ? { slashSkill: turn.slashSkill } : {}),
          scheduled: turn.unattended,
          ms,
          reviewEnabled: this.resolved.learning.review,
          minToolCalls: this.resolved.learning.min_tool_calls,
        });
        // One skill_run {skill_kind: text, via: turn} per text skill the turn used, in the same append (outcome.ts textSkillRuns)
        const runs = textSkillRuns(payload, { model: turn.effectiveModel.id });
        return this.core.ledgerAppend([{ kind: "turn_outcome", ...row, payload }, ...runs.map((r) => ({ kind: "skill_run" as const, ...row, payload: r }))]);
      })
      .then(
        () => undefined,
        (err: unknown) => {
          console.error(`[agent] ${this.agentId}: turn_outcome of turn ${turn.turnId} not recorded: ${err instanceof Error ? err.message : String(err)}`);
        },
      )
      .finally(() => {
        this.pendingOutcomes.delete(p);
      });
    this.pendingOutcomes.add(p);
  }

  private buildTurnTiming(t: TurnTiming, now = performance.now()) {
    const ms = (n: number) => Math.max(0, Math.round(n));
    return {
      session_ms: ms(t.sessionMs ?? 0),
      pre_ms: ms((t.preEndedAt ?? now) - t.startedAt),
      recall_ms: ms(t.recallMs ?? 0),
      model_ms: t.modelMs,
      tools_ms: ms(t.toolsMs),
      ledger_ms: ms(t.ledgerMs),
      total_ms: ms(now - t.startedAt),
    };
  }

  /** One aux line per turn: where the time went (ms). pre = before the first model call. */
  private logTurnTiming(turn: ActiveTurnState, t: TurnTiming): void {
    console.error(JSON.stringify({ level: "info", msg: "turn timing", agent: this.agentId, session: turn.sessionId, turn: turn.turnId, ...this.buildTurnTiming(t) }));
  }

  /** v1.2.0 N11: the turn's one stop decides the stop reason and what is said (turn_stop.ts stopPlan); then T3 compaction and turn_end. */
  private async finalizeTurn(session: SessionEntry, turn: ActiveTurnState): Promise<TurnRunResult> {
    if (session.toolCtxState.pendingGuardPromises.length > 0) await Promise.all(session.toolCtxState.pendingGuardPromises.splice(0));
    const stop = turn.stop;
    const plan = stopPlan(stop, turn);
    if (plan.guard) {
      const { budget, ...payload } = plan.guard;
      const receipt = await this.guardNotice(turn, payload, budget ? { budget } : {});
      if (stop?.kind === "budget") noteBudgetStop(this, stop, receipt.seq);
    }
    if (plan.text !== undefined) await this.emitSyntheticAssistantMessage(session, turn, plan.text);
    if (plan.error) this.emitBusEvent(turn.sessionId, turn.turnId, "error", { ...plan.error });
    if (plan.reason !== "error" && plan.reason !== "cancelled") await compactAtTurnEdge(this, session, turn.turnId, 0, "T3");

    const timingState = this.turnTimings.get(turn.turnId);
    const timing = timingState ? this.buildTurnTiming(timingState) : undefined;
    this.emitBusEvent(turn.sessionId, turn.turnId, "turn_end", { stop_reason: plan.reason, usage: turn.turnUsage, ...(timing ? { timing } : {}) });
    // C4: the outcome record, after turn_end and never awaited by the reply.
    this.recordOutcome(turn, plan.reason);
    return {
      stop_reason: plan.reason,
      usage: turn.turnUsage,
      ...(turn.unattended ? { text: cleanReply(turn.lastAssistantText ?? "") } : {}), // D44: no leaked tool-call markup in the answer
      ...(timing ? { timing } : {}),
    } as TurnRunResult;
  }

  /** A closing line of the runtime's (a stop, a clarify question): ledgered and ingested like a model reply, with no usage. */
  private async emitSyntheticAssistantMessage(session: SessionEntry, turn: ActiveTurnState, text: string): Promise<void> {
    const content: TextContent[] = [{ type: "text", text }];
    const m = turn.effectiveModel;
    const receipt = await this.appendLedgerReceipt("assistant_msg", { content, model: m.id }, turn.sessionId, turn.turnId);
    const assistantMsg: AssistantMessage = { role: "assistant", content, api: m.api, provider: m.provider, model: m.id, usage: ZERO_USAGE(), stopReason: "stop", timestamp: Date.now() };
    session.viewSeq = Math.max(session.viewSeq + 1, receipt.seq);
    await this.compiler.ingest(session.ctxState, {
      event_id: receipt.event_id,
      seq: session.viewSeq,
      kind: "assistant_msg",
      session_id: turn.sessionId,
      turn_id: turn.turnId,
      ts: new Date().toISOString(),
      payload: { content, model: m.id },
      message: assistantMsg,
    });
    session.agent.state.messages = [...session.agent.state.messages, assistantMsg];
    turn.lastAssistantText = text;
    this.emitBusEvent(turn.sessionId, turn.turnId, "message_update", { delta: text });
    this.emitBusEvent(turn.sessionId, turn.turnId, "message_end", { content }, receipt.event_id);
  }

  /** turn.steer: text for a turn already running (next model call) or, with none running, a follow-up for the next turn. */
  steerTurn(params: TurnSteerParams): Promise<{ ok: boolean; queued: "steer" | "follow_up" }> {
    return steerTurn(this, params);
  }

  /** R123 turn.btw (/btw): one short side answer beside the turn (steer.ts). */
  btwTurn(params: TurnBtwParams): Promise<{ ok: boolean; text: string }> {
    return btwTurn(this, params);
  }

  async cancelTurn(params: TurnCancelParams): Promise<{ ok: boolean }> {
    const turn = this.sessions.get(params.session_id)?.activeTurn;
    if (!turn) return { ok: false };
    stopTurn(turn, { kind: "cancelled" });
    turn.abortAll();
    return { ok: true };
  }

  async setModel(params: ModelSetParams): Promise<{ ok: boolean }> {
    const next = resolveCatalogModel(this.catalog, params.model);
    if (!next) throw new CoreError({ code: "E_NOT_FOUND", message: `unknown model ${params.model}` });
    if (params.scope === "session") {
      if (!params.session_id) throw new CoreError({ code: "E_BAD_REQUEST", message: "model.set with scope=session requires session_id" });
      const session = await getOrCreateSession(this, params.session_id);
      const from = (session.sessionModelOverride ?? this.defaultModel).id;
      session.sessionModelOverride = next;
      session.agent.state.model = toPiModel(next);
      await this.appendLedger("model_change", { scope: "session", from, to: next.id }, params.session_id, null);
      return { ok: true };
    }
    if (params.scope === "agent") {
      const from = this.defaultModel.id;
      this.defaultModel = next;
      for (const session of this.sessions.values()) {
        if (!session.sessionModelOverride) session.agent.state.model = toPiModel(next);
      }
      await this.appendLedger("model_change", { scope: "agent", from, to: next.id }, params.session_id ?? null, null);
      return { ok: true };
    }
    throw new CoreError({ code: "E_BAD_REQUEST", message: `invalid model.set scope ${String(params.scope)}` });
  }
}
