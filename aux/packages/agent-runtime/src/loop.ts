// Agent runtime loop: one pi-agent-core Agent per session, tools, LoopGuard, ledger-first events,
// session rebuild from ledger.read, caps, retry/fallback error handling, usage/cost, and model.set.
// Spec: docs/spec/03-architecture.md section 5.2 A3, docs/spec/05-design.md sections 2.2, 5.1, 6.1,
// schema/v1/aux-api.json, schema/v1/events.json, stories E04-S03, E04-S04, E06-S05, E06-S06, E20-S01, E20-S03, E20-S04.

import { Agent, type AgentEvent, type AgentMessage, type AgentTool } from "@earendil-works/pi-agent-core";
import {
  AssistantMessageEventStream,
  type AssistantMessage,
  type ImageContent,
  type TextContent,
  type ToolCall,
  type ToolResultMessage,
} from "@earendil-works/pi-ai";
import { stream as anthropicStream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiStream } from "@earendil-works/pi-ai/api/openai-completions";
import { CoreClient, CoreError, type LedgerEvent } from "@trellis/aux-sdk";
import { createDefaultRegistry, isClarifyResult, type GuardNotice, type Registry, type ToolContext } from "@trellis/tools";
import type { JsonRpcPeer } from "./bus.ts";
import {
  classifyProviderError,
  classifyThrownError,
  DEFAULT_RETRY_BACKOFFS_MS,
  MAX_PROVIDER_RETRIES,
} from "./errors.ts";
import { makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";
import {
  resolveCatalogModel,
  toPiModel,
  type AgentProfile,
  type CatalogModel,
  type ModelSetParams,
  type TurnCancelParams,
  type TurnRunParams,
  type TurnRunResult,
  type TurnStopReason,
  type TurnUsageSummary,
} from "./types.ts";
import { addTurnUsage, computeCallUsage, emptyTurnUsage, estimateMessagesChars } from "./usage.ts";

export interface AgentRuntimeOptions {
  agentId: string;
  workspace: string;
  coreEndpoint: string;
  core: CoreClient;
  bus: JsonRpcPeer;
  profile: AgentProfile;
  catalog: CatalogModel[];
  retryBackoffsMs?: readonly number[];
}

interface ResponseMeta {
  status: number;
  headers: Headers;
}

interface ActiveTurnState {
  turnId: string;
  sessionId: string;
  startedAt: number;
  abortController: AbortController;
  effectiveModel: CatalogModel;
  turnsUsed: number;
  toolCallsStarted: number;
  turnUsage: TurnUsageSummary;
  sentAgentStart: boolean;
  cancelled: boolean;
  wallCapHit: boolean;
  capHit?: { reason: "turn_cap" | "tool_cap" | "token_cap" | "wall_cap"; detail: string };
  clarifyText?: string;
  errorResult?: { code: string; class?: string; message: string; hint: string };
  lastAssistantMsg?: AssistantMessage;
  lastResponseMeta?: ResponseMeta;
  lastEstimatedInputChars: number;
}

interface SessionEntry {
  sessionId: string;
  agent: Agent;
  sessionModelOverride?: CatalogModel;
  activeTurn?: ActiveTurnState;
  toolCtxState: {
    turnId: string;
    onGuardNotice?: (n: GuardNotice) => void;
    pendingGuardPromises: Promise<void>[];
  };
}

function sleepWithAbort(ms: number, signal: AbortSignal): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false);
  if (ms <= 0) return Promise.resolve(true);
  return new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve(true);
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve(false);
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function buildSystemPrompt(profile: AgentProfile): string {
  const parts: string[] = [];
  if (profile.persona) parts.push(profile.persona);
  if (profile.role) parts.push(`Role: ${profile.role}`);
  return parts.length > 0 ? parts.join("\n\n") : "You are a helpful Trellis agent.";
}

function summarizeToolResult(result: unknown): string {
  if (!result || typeof result !== "object") return "";
  const content = (result as { content?: Array<{ type?: string; text?: string }> }).content;
  if (!Array.isArray(content)) return "";
  const text = content
    .filter((b) => b && b.type === "text" && typeof b.text === "string")
    .map((b) => b.text!)
    .join(" ");
  return text.length > 240 ? text.slice(0, 237) + "..." : text;
}

function normalizeArgs(args: unknown): Record<string, unknown> {
  return args && typeof args === "object" && !Array.isArray(args) ? (args as Record<string, unknown>) : {};
}

function extractBlobRef(result: unknown): string | undefined {
  const blob = (result as { details?: { cut?: { blob?: unknown } } } | undefined)?.details?.cut?.blob;
  if (typeof blob !== "string" || !blob) return undefined;
  if (/^sha256:[0-9a-f]{64}$/.test(blob)) return blob;
  if (/^[0-9a-f]{64}$/.test(blob)) return `sha256:${blob}`;
  return undefined;
}

export class AgentRuntime {
  private readonly agentId: string;
  private readonly workspace: string;
  private readonly coreEndpoint: string;
  private readonly core: CoreClient;
  private readonly bus: JsonRpcPeer;
  private readonly profile: AgentProfile;
  private readonly catalog: CatalogModel[];
  private readonly registry: Registry;
  private readonly retryBackoffsMs: readonly number[];
  private defaultModel: CatalogModel;
  private readonly sessions = new Map<string, SessionEntry>();

  constructor(opts: AgentRuntimeOptions) {
    this.agentId = opts.agentId;
    this.workspace = opts.workspace;
    this.coreEndpoint = opts.coreEndpoint;
    this.core = opts.core;
    this.bus = opts.bus;
    this.profile = opts.profile;
    this.catalog = opts.catalog;
    this.registry = createDefaultRegistry();
    this.retryBackoffsMs = opts.retryBackoffsMs ?? DEFAULT_RETRY_BACKOFFS_MS;

    const initialModel = resolveCatalogModel(this.catalog, this.profile.model) ?? this.catalog[0];
    if (!initialModel) {
      throw new Error(`agent ${this.agentId}: profile model ${this.profile.model} not found in catalog`);
    }
    this.defaultModel = initialModel;

    this.bus.onRequest((method, params) => this.handleBusRequest(method, params));
  }

  async close(): Promise<void> {
    for (const session of this.sessions.values()) {
      session.activeTurn?.abortController.abort();
      session.agent.abort();
      await this.registry.endSession(session.sessionId);
    }
    this.sessions.clear();
  }

  private async handleBusRequest(method: string, params: Record<string, unknown>): Promise<unknown> {
    switch (method) {
      case "turn.run":
        return this.runTurn(params as unknown as TurnRunParams);
      case "turn.cancel":
        return this.cancelTurn(params as unknown as TurnCancelParams);
      case "model.set":
        return this.setModel(params as unknown as ModelSetParams);
      default:
        throw new CoreError({ code: "E_NOT_FOUND", message: `unknown bus method ${method}` });
    }
  }

  private emitBusEvent(
    sessionId: string,
    turnId: string,
    type: string,
    data: Record<string, unknown>,
    ledgerEventId?: string,
  ): void {
    this.bus.notify("event", {
      agent: this.agentId,
      session_id: sessionId,
      turn_id: turnId,
      type,
      ...(ledgerEventId ? { ledger_event_id: ledgerEventId } : {}),
      data,
    });
  }

  private async appendLedger(
    kind: string,
    payload: unknown,
    sessionId?: string | null,
    turnId?: string | null,
  ): Promise<string> {
    const receipts = await this.core.ledgerAppend([
      {
        kind,
        agent_id: this.agentId,
        session_id: sessionId ?? null,
        turn_id: turnId ?? null,
        sensitivity: "internal",
        payload,
      },
    ]);
    return receipts[0]?.event_id ?? "";
  }

  private async getOrCreateSession(sessionId: string): Promise<SessionEntry> {
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;

    const rebuilt = await this.rebuildSessionFromLedger(sessionId);
    const activeModel = rebuilt.sessionModelOverride ?? this.defaultModel;

    const toolCtxState: SessionEntry["toolCtxState"] = {
      turnId: "",
      pendingGuardPromises: [],
    };

    const toolsets = this.profile.toolsets ?? [];
    const hasWebToolset = toolsets.includes("web");
    const toolCtx: ToolContext = {
      agentId: this.agentId,
      sessionId,
      get turnId() {
        return toolCtxState.turnId;
      },
      workspace: this.workspace,
      ...(hasWebToolset ? { fetch: makeCoreFetch(this.coreEndpoint, "web", "tool") as ToolContext["fetch"] } : {}),
      onGuardNotice(notice) {
        if (toolCtxState.onGuardNotice) {
          toolCtxState.onGuardNotice(notice);
        }
      },
    };

    const tools: AgentTool[] = await this.registry.toAgentTools(toolCtx, toolsets);

    let entry!: SessionEntry;
    const agent = new Agent({
      initialState: {
        systemPrompt: buildSystemPrompt(this.profile),
        model: toPiModel(activeModel),
        tools,
        messages: rebuilt.messages,
      },
      getApiKey: () => PLACEHOLDER_API_KEY,
      toolExecution: "parallel",
      streamFn: (_model, context, options) => {
        const turn = entry.activeTurn;
        const catalogModel =
          turn?.effectiveModel ??
          resolveCatalogModel(this.catalog, _model.id) ??
          entry.sessionModelOverride ??
          this.defaultModel;

        if (catalogModel.api !== "anthropic-messages" && catalogModel.api !== "openai-completions") {
          const errStream = new AssistantMessageEventStream();
          queueMicrotask(() => {
            errStream.push({
              type: "error",
              reason: "error",
              error: {
                role: "assistant",
                content: [],
                api: catalogModel.api,
                provider: catalogModel.provider,
                model: catalogModel.id,
                usage: {
                  input: 0,
                  output: 0,
                  cacheRead: 0,
                  cacheWrite: 0,
                  totalTokens: 0,
                  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
                },
                stopReason: "error",
                errorMessage: `unsupported model api: ${catalogModel.api}`,
                timestamp: Date.now(),
              },
            });
          });
          return errStream;
        }

        if (turn) {
          turn.lastEstimatedInputChars = estimateMessagesChars(context.messages);
          turn.lastResponseMeta = undefined;
        }

        const baseFetch = makeCoreFetch(this.coreEndpoint, catalogModel.egress_profile, "model");
        const wrappedFetch: typeof fetch = async (input, init) => {
          const res = await baseFetch(input, init);
          if (turn) {
            turn.lastResponseMeta = { status: res.status, headers: res.headers };
          }
          return res;
        };

        const piModel = toPiModel(catalogModel);
        const streamCall = catalogModel.api === "anthropic-messages" ? anthropicStream : openaiStream;
        return streamCall(piModel as never, context, {
          ...(options ?? {}),
          apiKey: PLACEHOLDER_API_KEY,
          fetch: wrappedFetch,
          maxRetries: 0,
        });
      },
      beforeToolCall: async ({ toolCall }) => {
        const turn = entry.activeTurn;
        if (!turn) return undefined;

        const caps = this.profile.caps;
        if (caps?.wall_s !== undefined && (Date.now() - turn.startedAt) / 1000 >= caps.wall_s) {
          turn.wallCapHit = true;
          turn.capHit = { reason: "wall_cap", detail: `wall time cap (${caps.wall_s}s) reached` };
          return { block: true, reason: `E_CAP_REACHED wall time cap (${caps.wall_s}s) reached`, terminate: true };
        }
        if (caps?.tool_calls !== undefined && turn.toolCallsStarted >= caps.tool_calls) {
          turn.capHit = {
            reason: "tool_cap",
            detail: `tool_calls cap (${caps.tool_calls}) reached before ${toolCall.name}`,
          };
          return {
            block: true,
            reason: `E_CAP_REACHED tool_calls cap (${caps.tool_calls}) reached`,
            terminate: true,
          };
        }
        turn.toolCallsStarted++;
        return undefined;
      },
      finishTurn: async (turnCtx) => {
        const turn = entry.activeTurn;
        if (!turn) return undefined;
        if (turn.capHit || turn.clarifyText !== undefined) {
          return { action: "end" };
        }
        const caps = this.profile.caps;
        if (caps?.wall_s !== undefined && (Date.now() - turn.startedAt) / 1000 >= caps.wall_s) {
          turn.wallCapHit = true;
          turn.capHit = { reason: "wall_cap", detail: `wall time cap (${caps.wall_s}s) reached` };
          return { action: "end" };
        }
        if (caps?.input_tokens !== undefined && turn.turnUsage.input >= caps.input_tokens) {
          turn.capHit = {
            reason: "token_cap",
            detail: `input_tokens cap (${caps.input_tokens}) reached (used ${turn.turnUsage.input})`,
          };
          return { action: "end" };
        }
        if (caps?.turns !== undefined && turnCtx.toolResults.length > 0 && turn.turnsUsed >= caps.turns) {
          turn.capHit = { reason: "turn_cap", detail: `turns cap (${caps.turns}) reached` };
          return { action: "end" };
        }
        return undefined;
      },
    });

    entry = {
      sessionId,
      agent,
      sessionModelOverride: rebuilt.sessionModelOverride,
      toolCtxState,
    };

    agent.subscribe((ev) => this.onAgentEvent(entry, ev));
    this.sessions.set(sessionId, entry);
    return entry;
  }

  private async onAgentEvent(session: SessionEntry, ev: AgentEvent): Promise<void> {
    const turn = session.activeTurn;
    if (!turn) return;

    switch (ev.type) {
      case "agent_start": {
        if (!turn.sentAgentStart) {
          turn.sentAgentStart = true;
          this.emitBusEvent(turn.sessionId, turn.turnId, "agent_start", {});
        }
        break;
      }
      case "turn_start": {
        this.emitBusEvent(turn.sessionId, turn.turnId, "turn_start", {
          model: turn.effectiveModel.id,
        });
        break;
      }
      case "message_update": {
        if (ev.assistantMessageEvent.type === "text_delta" && ev.assistantMessageEvent.delta.length > 0) {
          this.emitBusEvent(turn.sessionId, turn.turnId, "message_update", {
            delta: ev.assistantMessageEvent.delta,
          });
        }
        break;
      }
      case "message_end": {
        if (ev.message.role !== "assistant") break;
        const msg = ev.message as AssistantMessage;
        turn.lastAssistantMsg = msg;
        if (msg.stopReason === "error" || msg.stopReason === "aborted") {
          break;
        }
        turn.turnsUsed++;
        const callUsage = computeCallUsage(msg, turn.effectiveModel, turn.lastEstimatedInputChars);
        addTurnUsage(turn.turnUsage, callUsage);

        // Ledger first: usage, then assistant_msg before message_end bus event
        await this.appendLedger("usage", callUsage, turn.sessionId, turn.turnId);
        const assistantLedgerId = await this.appendLedger(
          "assistant_msg",
          {
            content: msg.content,
            model: msg.model,
            usage: callUsage,
          },
          turn.sessionId,
          turn.turnId,
        );
        this.emitBusEvent(
          turn.sessionId,
          turn.turnId,
          "message_end",
          { content: msg.content },
          assistantLedgerId,
        );
        break;
      }
      case "tool_execution_start": {
        const args = normalizeArgs(ev.args);
        const ledgerId = await this.appendLedger(
          "tool_call",
          { tool_call_id: ev.toolCallId, tool: ev.toolName, args },
          turn.sessionId,
          turn.turnId,
        );
        this.emitBusEvent(
          turn.sessionId,
          turn.turnId,
          "tool_execution_start",
          { tool_call_id: ev.toolCallId, tool: ev.toolName, args },
          ledgerId,
        );
        break;
      }
      case "tool_execution_end": {
        // Ensure any guard_notice emitted synchronously inside Registry.runTool is ledgered & sent first.
        if (session.toolCtxState.pendingGuardPromises.length > 0) {
          await Promise.all(session.toolCtxState.pendingGuardPromises.splice(0));
        }
        if (!ev.isError && isClarifyResult(ev.result)) {
          const data = ev.result.details.data;
          const opts = data.options?.length ? `\n${data.options.map((o, i) => `${i + 1}. ${o}`).join("\n")}` : "";
          turn.clarifyText = `${data.question}${opts}`;
        }
        const durationMs = Math.max(0, Math.round(ev.durationMs ?? 0));
        const truncated = Boolean((ev.result as { details?: { cut?: unknown } } | undefined)?.details?.cut);
        const blobRef = extractBlobRef(ev.result);
        const content = (ev.result as { content?: unknown } | undefined)?.content ?? [];

        const ledgerId = await this.appendLedger(
          "tool_result",
          {
            tool_call_id: ev.toolCallId,
            ok: !ev.isError,
            content,
            ...(blobRef ? { blob_ref: blobRef } : {}),
            truncated,
            duration_ms: durationMs,
          },
          turn.sessionId,
          turn.turnId,
        );
        this.emitBusEvent(
          turn.sessionId,
          turn.turnId,
          "tool_execution_end",
          {
            tool_call_id: ev.toolCallId,
            ok: !ev.isError,
            summary: summarizeToolResult(ev.result),
            duration_ms: durationMs,
          },
          ledgerId,
        );
        break;
      }
    }
  }

  private async rebuildSessionFromLedger(
    sessionId: string,
  ): Promise<{ messages: AgentMessage[]; sessionModelOverride?: CatalogModel }> {
    const events: LedgerEvent[] = [];
    let fromSeq = 1;
    for (;;) {
      const page = await this.core.ledgerRead({
        from_seq: fromSeq,
        limit: 500,
        filter: { agent_id: this.agentId, session_id: sessionId },
      });
      events.push(...page.events);
      if (page.events.length < 500) break;
      fromSeq = page.events[page.events.length - 1]!.seq + 1;
    }

    const messages: AgentMessage[] = [];
    const toolNames = new Map<string, string>();
    const openToolCalls = new Map<string, string>();
    let sessionModelOverride: CatalogModel | undefined;

    const flushInterruptedTools = (ts: number) => {
      for (const [id, name] of openToolCalls) {
        const interrupted: ToolResultMessage = {
          role: "toolResult",
          toolCallId: id,
          toolName: name,
          content: [{ type: "text", text: "E_UNAVAILABLE tool call interrupted by process restart" }],
          isError: true,
          timestamp: ts,
        };
        messages.push(interrupted);
      }
      openToolCalls.clear();
    };

    for (const ev of events) {
      const ts = Date.parse(ev.ts) || Date.now();
      const payload = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;

      switch (ev.kind) {
        case "user_msg": {
          flushInterruptedTools(ts);
          const content = Array.isArray(payload.content)
            ? (payload.content as (TextContent | ImageContent)[])
            : [{ type: "text" as const, text: String(payload.content ?? "") }];
          messages.push({ role: "user", content, timestamp: ts });
          break;
        }
        case "assistant_msg": {
          flushInterruptedTools(ts);
          const modelId = typeof payload.model === "string" ? payload.model : this.defaultModel.id;
          const catModel = resolveCatalogModel(this.catalog, modelId) ?? this.defaultModel;
          const rawContent = Array.isArray(payload.content)
            ? (payload.content as AssistantMessage["content"])
            : [{ type: "text" as const, text: String(payload.content ?? "") }];
          const toolCalls = rawContent.filter((b): b is ToolCall => b?.type === "toolCall");
          for (const tc of toolCalls) {
            toolNames.set(tc.id, tc.name);
            openToolCalls.set(tc.id, tc.name);
          }
          messages.push({
            role: "assistant",
            content: rawContent,
            api: catModel.api,
            provider: catModel.provider,
            model: modelId,
            usage: {
              input: 0,
              output: 0,
              cacheRead: 0,
              cacheWrite: 0,
              totalTokens: 0,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            },
            stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
            timestamp: ts,
          });
          break;
        }
        case "tool_call": {
          const id = typeof payload.tool_call_id === "string" ? payload.tool_call_id : "";
          const name = typeof payload.tool === "string" ? payload.tool : "";
          if (id) toolNames.set(id, name);
          break;
        }
        case "tool_result": {
          const id = typeof payload.tool_call_id === "string" ? payload.tool_call_id : "";
          const name = toolNames.get(id) ?? "";
          openToolCalls.delete(id);
          const rawContent = payload.content;
          const content: (TextContent | ImageContent)[] = Array.isArray(rawContent)
            ? (rawContent as (TextContent | ImageContent)[])
            : [{ type: "text", text: typeof rawContent === "string" ? rawContent : JSON.stringify(rawContent ?? "") }];
          messages.push({
            role: "toolResult",
            toolCallId: id,
            toolName: name,
            content,
            isError: payload.ok === false,
            durationMs: typeof payload.duration_ms === "number" ? payload.duration_ms : 0,
            timestamp: ts,
          });
          break;
        }
        case "model_change": {
          if (payload.scope === "session" && typeof payload.to === "string") {
            const m = resolveCatalogModel(this.catalog, payload.to);
            if (m) sessionModelOverride = m;
          }
          break;
        }
      }
    }

    flushInterruptedTools(Date.now());
    return { messages, sessionModelOverride };
  }

  async runTurn(params: TurnRunParams): Promise<TurnRunResult> {
    if (!params.session_id || !params.turn_id || typeof params.text !== "string") {
      throw new CoreError({ code: "E_BAD_REQUEST", message: "turn.run requires session_id, turn_id, and text" });
    }

    const session = await this.getOrCreateSession(params.session_id);
    if (session.activeTurn) {
      throw new CoreError({ code: "E_CONFLICT", message: `turn already running for session ${params.session_id}` });
    }

    let effectiveModel = session.sessionModelOverride ?? this.defaultModel;
    if (params.model !== undefined && params.model !== "") {
      const override = resolveCatalogModel(this.catalog, params.model);
      if (!override) {
        throw new CoreError({ code: "E_NOT_FOUND", message: `unknown model ${params.model}` });
      }
      effectiveModel = override;
    }

    session.agent.state.model = toPiModel(effectiveModel);

    const turn: ActiveTurnState = {
      turnId: params.turn_id,
      sessionId: params.session_id,
      startedAt: Date.now(),
      abortController: new AbortController(),
      effectiveModel,
      turnsUsed: 0,
      toolCallsStarted: 0,
      turnUsage: emptyTurnUsage(),
      sentAgentStart: false,
      cancelled: false,
      wallCapHit: false,
      lastEstimatedInputChars: 0,
    };

    session.activeTurn = turn;
    session.toolCtxState.turnId = params.turn_id;
    session.toolCtxState.onGuardNotice = (notice: GuardNotice) => {
      const p = (async () => {
        const ledgerId = await this.appendLedger("guard_notice", notice, turn.sessionId, turn.turnId);
        this.emitBusEvent(turn.sessionId, turn.turnId, "guard_notice", { ...notice }, ledgerId);
      })();
      session.toolCtxState.pendingGuardPromises.push(p);
    };

    let wallTimer: NodeJS.Timeout | undefined;
    const caps = this.profile.caps;
    if (caps?.wall_s !== undefined && caps.wall_s > 0) {
      wallTimer = setTimeout(() => {
        turn.wallCapHit = true;
        turn.capHit = { reason: "wall_cap", detail: `wall time cap (${caps.wall_s}s) reached` };
        turn.abortController.abort();
        session.agent.abort();
      }, caps.wall_s * 1000);
      wallTimer.unref();
    }

    try {
      // Ledger first: user_msg before any bus event or model call
      await this.appendLedger(
        "user_msg",
        {
          content: [{ type: "text", text: params.text }],
          model: turn.effectiveModel.id,
        },
        turn.sessionId,
        turn.turnId,
      );

      // Immediate cap checks before invoking model
      if (caps?.turns !== undefined && caps.turns <= 0) {
        turn.capHit = { reason: "turn_cap", detail: `turns cap (${caps.turns}) reached` };
      } else if (caps?.wall_s !== undefined && caps.wall_s <= 0) {
        turn.wallCapHit = true;
        turn.capHit = { reason: "wall_cap", detail: `wall time cap (${caps.wall_s}s) reached` };
      }

      if (!turn.capHit) {
        await this.executeWithRetryAndFallback(session, turn, params.text);
      }

      return await this.finalizeTurn(session, turn);
    } catch (err) {
      const classified = classifyThrownError(err);
      this.emitBusEvent(turn.sessionId, turn.turnId, "error", classified);
      this.emitBusEvent(turn.sessionId, turn.turnId, "turn_end", {
        stop_reason: "error",
        usage: turn.turnUsage,
      });
      return { stop_reason: "error", usage: turn.turnUsage };
    } finally {
      if (wallTimer) clearTimeout(wallTimer);
      session.toolCtxState.onGuardNotice = undefined;
      session.activeTurn = undefined;
    }
  }

  private async executeWithRetryAndFallback(
    session: SessionEntry,
    turn: ActiveTurnState,
    text: string,
  ): Promise<void> {
    const triedModels = new Set<string>([turn.effectiveModel.id]);
    const fallbackChain = this.profile.fallback ?? [];
    let retryCount = 0;
    let firstRun = true;

    for (;;) {
      turn.lastAssistantMsg = undefined;
      if (firstRun) {
        firstRun = false;
        await session.agent.prompt(text);
      } else {
        await session.agent.continue();
      }

      if (turn.cancelled) return;
      if (turn.capHit) return;

      const lastMsg = turn.lastAssistantMsg as AssistantMessage | undefined;
      if (!lastMsg) return;

      if (lastMsg.stopReason === "aborted") {
        if (!turn.wallCapHit) {
          turn.cancelled = true;
        }
        return;
      }

      if (lastMsg.stopReason !== "error") {
        return;
      }

      // Drop the failed error AssistantMessage from agent transcript so retries/continuations stay valid
      const msgs = session.agent.state.messages;
      if (msgs.length > 0 && msgs[msgs.length - 1] === lastMsg) {
        session.agent.state.messages = msgs.slice(0, -1);
      }

      const secretName = turn.effectiveModel.egress_profile || turn.effectiveModel.provider;
      const classified = classifyProviderError(lastMsg, {
        contextWindow: turn.effectiveModel.context_window,
        status: turn.lastResponseMeta?.status,
        headers: turn.lastResponseMeta?.headers,
        secretName,
        fallbackChain,
        triedModels,
      });

      if (classified.kind === "core_passthrough") {
        turn.errorResult = {
          code: classified.code,
          message: classified.message,
          hint: classified.hint,
        };
        return;
      }

      if (classified.class === "retry" && retryCount < MAX_PROVIDER_RETRIES) {
        retryCount++;
        const defaultDelay = this.retryBackoffsMs[retryCount - 1] ?? this.retryBackoffsMs.at(-1) ?? 4000;
        const delayMs = classified.retryAfterMs !== undefined ? classified.retryAfterMs : defaultDelay;
        const ok = await sleepWithAbort(delayMs, turn.abortController.signal);
        if (!ok) {
          if (!turn.wallCapHit) turn.cancelled = true;
          return;
        }
        continue;
      }

      if (classified.class === "fallback" && classified.fallbackModelId) {
        const nextCat = resolveCatalogModel(this.catalog, classified.fallbackModelId);
        if (nextCat) {
          const prevId = turn.effectiveModel.id;
          turn.effectiveModel = nextCat;
          session.sessionModelOverride = nextCat;
          session.agent.state.model = toPiModel(nextCat);
          triedModels.add(nextCat.id);
          retryCount = 0;
          await this.appendLedger(
            "model_change",
            { scope: "session", from: prevId, to: nextCat.id },
            turn.sessionId,
            turn.turnId,
          );
          continue;
        }
      }

      turn.errorResult = {
        code: classified.code,
        class: classified.class,
        message: classified.message,
        hint: classified.hint,
      };
      return;
    }
  }

  private async finalizeTurn(session: SessionEntry, turn: ActiveTurnState): Promise<TurnRunResult> {
    if (session.toolCtxState.pendingGuardPromises.length > 0) {
      await Promise.all(session.toolCtxState.pendingGuardPromises.splice(0));
    }

    let stopReason: TurnStopReason;

    if (turn.capHit) {
      stopReason = turn.capHit.reason;
      const guardPayload = { kind: "cap", detail: turn.capHit.detail };
      const guardLedgerId = await this.appendLedger("guard_notice", guardPayload, turn.sessionId, turn.turnId);
      this.emitBusEvent(turn.sessionId, turn.turnId, "guard_notice", guardPayload, guardLedgerId);

      const capMessage = `Stopped: reached ${turn.capHit.reason} (${turn.capHit.detail}). Send a follow-up message to continue or raise the cap in the agent profile.`;
      await this.emitSyntheticAssistantMessage(session, turn, capMessage);
    } else if (turn.errorResult) {
      stopReason = "error";
      this.emitBusEvent(turn.sessionId, turn.turnId, "error", turn.errorResult);
    } else if (turn.cancelled) {
      stopReason = "cancelled";
    } else if (turn.clarifyText !== undefined) {
      stopReason = "clarify";
      await this.emitSyntheticAssistantMessage(session, turn, turn.clarifyText);
    } else {
      stopReason = "end";
    }

    this.emitBusEvent(turn.sessionId, turn.turnId, "turn_end", {
      stop_reason: stopReason,
      usage: turn.turnUsage,
    });

    return {
      stop_reason: stopReason,
      usage: turn.turnUsage,
    };
  }

  private async emitSyntheticAssistantMessage(
    session: SessionEntry,
    turn: ActiveTurnState,
    text: string,
  ): Promise<void> {
    const content: TextContent[] = [{ type: "text", text }];
    const ledgerId = await this.appendLedger(
      "assistant_msg",
      { content, model: turn.effectiveModel.id },
      turn.sessionId,
      turn.turnId,
    );
    const assistantMsg: AssistantMessage = {
      role: "assistant",
      content,
      api: turn.effectiveModel.api,
      provider: turn.effectiveModel.provider,
      model: turn.effectiveModel.id,
      usage: {
        input: 0,
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 0,
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
      },
      stopReason: "stop",
      timestamp: Date.now(),
    };
    session.agent.state.messages = [...session.agent.state.messages, assistantMsg];
    this.emitBusEvent(turn.sessionId, turn.turnId, "message_update", { delta: text });
    this.emitBusEvent(turn.sessionId, turn.turnId, "message_end", { content }, ledgerId);
  }

  async cancelTurn(params: TurnCancelParams): Promise<{ ok: boolean }> {
    const session = this.sessions.get(params.session_id);
    if (!session?.activeTurn) return { ok: false };
    session.activeTurn.cancelled = true;
    session.activeTurn.abortController.abort();
    session.agent.abort();
    return { ok: true };
  }

  async setModel(params: ModelSetParams): Promise<{ ok: boolean }> {
    const nextModel = resolveCatalogModel(this.catalog, params.model);
    if (!nextModel) {
      throw new CoreError({ code: "E_NOT_FOUND", message: `unknown model ${params.model}` });
    }

    if (params.scope === "session") {
      if (!params.session_id) {
        throw new CoreError({ code: "E_BAD_REQUEST", message: "model.set with scope=session requires session_id" });
      }
      const session = await this.getOrCreateSession(params.session_id);
      const fromId = (session.sessionModelOverride ?? this.defaultModel).id;
      session.sessionModelOverride = nextModel;
      session.agent.state.model = toPiModel(nextModel);
      await this.appendLedger(
        "model_change",
        { scope: "session", from: fromId, to: nextModel.id },
        params.session_id,
        null,
      );
      return { ok: true };
    }

    if (params.scope === "agent") {
      const fromId = this.defaultModel.id;
      this.defaultModel = nextModel;
      for (const session of this.sessions.values()) {
        if (!session.sessionModelOverride) {
          session.agent.state.model = toPiModel(nextModel);
        }
      }
      await this.appendLedger(
        "model_change",
        { scope: "agent", from: fromId, to: nextModel.id },
        params.session_id ?? null,
        null,
      );
      return { ok: true };
    }

    throw new CoreError({ code: "E_BAD_REQUEST", message: `invalid model.set scope ${String(params.scope)}` });
  }
}
