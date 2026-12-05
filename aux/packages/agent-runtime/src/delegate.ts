// R24 batch C part 2: in-turn sub-agent runner for delegate_task (Hermes tools/delegate_tool.py pattern).
// Runs up to 3 child Agents in parallel with fresh context, own model (same as parent turn), a subset of
// the parent's tools (no nested delegation, no clarify/escalation), shared parent budget caps, and ledger
// events recorded under the parent turn. Stop / abort cancels all running children.

import { randomUUID } from "node:crypto";
import { Agent, type AgentEvent, type AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import { stream as anthropicStream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiStream } from "@earendil-works/pi-ai/api/openai-completions";
import type { Registry, RunContext, ToolContext } from "@trellis/tools";
import { PageViews } from "../../tools/src/page_view.ts";
import { trimPageHistory } from "./page_history.ts";
import type { DelegateChildResult, DelegateSubTask } from "../../tools/src/delegate.ts";
import { isWaitCall } from "../../tools/src/pane.ts";
import { makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";
import { resolveCatalogModel, toPiModel, type AgentCaps, type CatalogModel, type TurnUsageSummary } from "./types.ts";
import { addTurnUsage, computeCallUsage, emptyTurnUsage, estimateMessagesChars } from "./usage.ts";

export const CHILD_MAX_TURNS = 25;
export const CHILD_SUMMARY_MAX_CHARS = 2_000;
export const BLOCKED_CHILD_TOOLSETS: ReadonlySet<string> = new Set([
  "delegate",
  "interaction",
  "escalation",
  "mission",
  "change",
]);

export interface ParentTurnHandle {
  turnId: string;
  sessionId: string;
  startedAt: number;
  /** R87: the parent turn's effective wall limit (turn.run wall_s, else the profile's caps.wall_s). */
  wallS?: number;
  abortController: AbortController;
  turnUsage: TurnUsageSummary;
  childAborts: Set<() => void>;
  /** R125: the parent turn's step limit (undefined = none), the steps started so far, and counting one more. */
  stepLimit(): number | undefined;
  getToolCallsStarted(): number;
  countStep(): Promise<void>;
  setCapHit(c: { reason: "turn_cap" | "tool_cap" | "token_cap" | "wall_cap"; detail: string }): void;
}

export interface DelegateRunnerDeps {
  coreEndpoint: string;
  registry: Registry;
  parentToolsets: readonly string[];
  model: CatalogModel;
  caps?: AgentCaps;
  inputCap: number;
  parentTurn: ParentTurnHandle;
  childSessions: Set<string>;
  appendLedger(kind: string, payload: unknown, sessionId: string, turnId: string): Promise<string>;
  emitBusEvent(sessionId: string, turnId: string, type: string, data: Record<string, unknown>, ledgerEventId?: string): void;
}

function buildChildSystemPrompt(): string {
  return [
    "You are a helper sub-agent working on one focused sub-task.",
    "Use your tools to complete the goal, then reply with a concise, factual summary of what you found or did.",
    "Do not ask the user questions; work autonomously with the context provided.",
  ].join("\n");
}

function buildChildUserMessage(task: DelegateSubTask): string {
  if (!task.context) return `Goal:\n${task.goal}`;
  return `Goal:\n${task.goal}\n\nContext:\n${task.context}`;
}

function clipSummary(s: string): string {
  const trimmed = s.trim();
  if (trimmed.length <= CHILD_SUMMARY_MAX_CHARS) return trimmed;
  return `${trimmed.slice(0, CHILD_SUMMARY_MAX_CHARS - 3)}...`;
}

function extractText(msg: AssistantMessage | undefined): string {
  if (!msg) return "";
  return msg.content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("");
}

function combineSignals(a: AbortSignal, b?: AbortSignal): AbortSignal {
  if (!b) return a;
  if (typeof AbortSignal.any === "function") return AbortSignal.any([a, b]);
  const ac = new AbortController();
  const onAbort = () => ac.abort();
  if (a.aborted || b.aborted) {
    ac.abort();
    return ac.signal;
  }
  a.addEventListener("abort", onAbort, { once: true });
  b.addEventListener("abort", onAbort, { once: true });
  return ac.signal;
}

export async function runDelegatedChildren(
  deps: DelegateRunnerDeps,
  tasks: DelegateSubTask[],
  opts: { ctx: RunContext; toolsets?: string[]; signal: AbortSignal },
): Promise<DelegateChildResult[]> {
  return Promise.all(tasks.map((task, index) => runOneChild(deps, task, index, opts)));
}

async function runOneChild(
  deps: DelegateRunnerDeps,
  task: DelegateSubTask,
  index: number,
  opts: { ctx: RunContext; toolsets?: string[]; signal: AbortSignal },
): Promise<DelegateChildResult> {
  const { parentTurn, caps } = deps;
  // R87: the parent turn's effective wall (turn.run wall_s when given), not the profile's flat cap.
  const wallS = parentTurn.wallS ?? caps?.wall_s;
  const childId = `${parentTurn.turnId}:c${index + 1}:${randomUUID().slice(0, 8)}`;
  const childSessionId = `${parentTurn.sessionId}:delegate:${childId}`;
  deps.childSessions.add(childSessionId);

  const allowedBase = deps.parentToolsets.filter((t) => !BLOCKED_CHILD_TOOLSETS.has(t));
  const requested = opts.toolsets?.length ? new Set(opts.toolsets) : undefined;
  const childToolsets = requested ? allowedBase.filter((t) => requested.has(t)) : allowedBase;

  const childToolCtx: ToolContext = {
    agentId: opts.ctx.agentId,
    sessionId: childSessionId,
    turnId: parentTurn.turnId,
    workspace: opts.ctx.workspace,
    ...(opts.ctx.home ? { home: opts.ctx.home } : {}),
    ...(opts.ctx.env ? { env: opts.ctx.env } : {}),
    ...(opts.ctx.fetch ? { fetch: opts.ctx.fetch } : {}),
    ...(opts.ctx.core ? { core: opts.ctx.core } : {}),
    pageViews: new PageViews(), // D108i: a child has its own conversation, so its own last-seen pages
  };

  const childAc = new AbortController();
  const onOuterAbort = () => childAc.abort();
  if (opts.signal.aborted || parentTurn.abortController.signal.aborted) {
    childAc.abort();
  } else {
    opts.signal.addEventListener("abort", onOuterAbort, { once: true });
    parentTurn.abortController.signal.addEventListener("abort", onOuterAbort, { once: true });
  }

  let childAgent: Agent | undefined;
  const abortHandle = () => {
    childAc.abort();
    childAgent?.abort();
  };
  parentTurn.childAborts.add(abortHandle);

  const childUsage = emptyTurnUsage();
  let childTurnsUsed = 0;
  let childToolCalls = 0;
  let lastAssistantMsg: AssistantMessage | undefined;
  let childError: string | undefined;
  let lastEstimatedInputChars = 0;
  const childMaxTurns = caps?.turns !== undefined ? Math.min(caps.turns, CHILD_MAX_TURNS) : CHILD_MAX_TURNS;

  const startLedgerId = await deps.appendLedger(
    "delegate_start",
    { child_id: childId, index, goal: task.goal, model: deps.model.id, depth: 1, toolsets: childToolsets },
    parentTurn.sessionId,
    parentTurn.turnId,
  );
  deps.emitBusEvent(
    parentTurn.sessionId,
    parentTurn.turnId,
    "delegate_start",
    { child_id: childId, index, goal: task.goal, model: deps.model.id, depth: 1 },
    startLedgerId,
  );

  let status: "ok" | "error" | "cancelled" = "ok";
  let summary = "";

  try {
    if (childAc.signal.aborted) {
      status = "cancelled";
      summary = "cancelled before start";
      return { index, goal: task.goal, status, summary };
    }

    const rawTools = await deps.registry.toAgentTools(childToolCtx, childToolsets);
    const tools: AgentTool[] = rawTools.map((t) => ({
      ...t,
      execute: (toolCallId, params, sig) => t.execute(toolCallId, params, combineSignals(childAc.signal, sig)),
    }));

    const pendingUsageWrites: Promise<void>[] = [];

    childAgent = new Agent({
      initialState: {
        systemPrompt: buildChildSystemPrompt(),
        model: toPiModel(deps.model),
        tools,
        messages: [],
      },
      getApiKey: () => PLACEHOLDER_API_KEY,
      toolExecution: "parallel",
      transformContext: async (messages) => {
        const { replaced, present } = trimPageHistory(messages);
        childToolCtx.pageViews!.keepOnly(present);
        return messages.map((m, i) => replaced.get(i) ?? m);
      },
      streamFn: (_model, context, options) => {
        const model = resolveCatalogModel([deps.model], _model.id) ?? deps.model;
        lastEstimatedInputChars = estimateMessagesChars(context.messages);
        const call = model.api === "anthropic-messages" ? anthropicStream : openaiStream;
        return call(toPiModel(model) as never, context, {
          ...(options ?? {}),
          signal: combineSignals(childAc.signal, options?.signal),
          apiKey: PLACEHOLDER_API_KEY,
          fetch: makeCoreFetch(deps.coreEndpoint, model.egress_profile, "model"),
          maxRetries: 0,
        });
      },
      beforeToolCall: async ({ toolCall, args }) => {
        if (childAc.signal.aborted) {
          return { block: true, reason: "E_STOPPED delegation cancelled", terminate: true };
        }
        if (wallS !== undefined && (Date.now() - parentTurn.startedAt) / 1000 >= wallS) {
          const detail = `wall time cap (${wallS}s) reached`;
          parentTurn.setCapHit({ reason: "wall_cap", detail });
          return { block: true, reason: `E_CAP_REACHED ${detail}`, terminate: true };
        }
        const wait = isWaitCall(toolCall.name, args);
        const limit = parentTurn.stepLimit();
        if (!wait && limit !== undefined && parentTurn.getToolCallsStarted() >= limit) {
          const detail = `tool_calls cap (${limit}) reached before ${toolCall.name}`;
          parentTurn.setCapHit({ reason: "tool_cap", detail });
          return { block: true, reason: `E_CAP_REACHED ${detail}`, terminate: true };
        }
        if (!wait) await parentTurn.countStep();
        childToolCalls++;
        return undefined;
      },
      finishTurn: async (turnCtx) => {
        if (childAc.signal.aborted) return { action: "end" };
        if (wallS !== undefined && (Date.now() - parentTurn.startedAt) / 1000 >= wallS) {
          parentTurn.setCapHit({ reason: "wall_cap", detail: `wall time cap (${wallS}s) reached` });
          return { action: "end" };
        }
        if (parentTurn.turnUsage.input >= deps.inputCap) {
          parentTurn.setCapHit({
            reason: "token_cap",
            detail: `input_tokens cap (${deps.inputCap}) reached (used ${parentTurn.turnUsage.input})`,
          });
          return { action: "end" };
        }
        if (turnCtx.toolResults.length > 0 && childTurnsUsed >= childMaxTurns) {
          childError = `E_CAP_REACHED child turns cap (${childMaxTurns}) reached`;
          return { action: "end" };
        }
        return undefined;
      },
    });

    childAgent.subscribe((ev: AgentEvent) => {
      if (ev.type === "message_end" && ev.message.role === "assistant") {
        const msg = ev.message as AssistantMessage;
        lastAssistantMsg = msg;
        if (msg.stopReason === "error" || msg.stopReason === "aborted") {
          if (msg.errorMessage) childError = msg.errorMessage;
          return;
        }
        childTurnsUsed++;
        const callUsage = computeCallUsage(msg, deps.model, lastEstimatedInputChars);
        addTurnUsage(childUsage, callUsage);
        addTurnUsage(parentTurn.turnUsage, callUsage);
        pendingUsageWrites.push(
          deps
            .appendLedger(
              "usage",
              { ...callUsage, lane: "delegate", child_id: childId },
              parentTurn.sessionId,
              parentTurn.turnId,
            )
            .then(() => {}),
        );
      }
    });

    await childAgent.prompt(buildChildUserMessage(task));
    await Promise.allSettled(pendingUsageWrites);

    if (childAc.signal.aborted || lastAssistantMsg?.stopReason === "aborted") {
      status = "cancelled";
      summary = clipSummary(extractText(lastAssistantMsg) || "cancelled");
    } else if (lastAssistantMsg?.stopReason === "error" || childError) {
      status = "error";
      summary = clipSummary(childError || lastAssistantMsg?.errorMessage || "sub-agent failed");
    } else {
      status = "ok";
      summary = clipSummary(extractText(lastAssistantMsg) || "(no summary)");
    }
    return { index, goal: task.goal, status, summary };
  } catch (err) {
    if (childAc.signal.aborted) {
      status = "cancelled";
      summary = "cancelled";
    } else {
      status = "error";
      summary = clipSummary(err instanceof Error ? err.message : String(err));
    }
    return { index, goal: task.goal, status, summary };
  } finally {
    opts.signal.removeEventListener("abort", onOuterAbort);
    parentTurn.abortController.signal.removeEventListener("abort", onOuterAbort);
    parentTurn.childAborts.delete(abortHandle);
    deps.childSessions.delete(childSessionId);
    await deps.registry.endSession(childSessionId);

    const endLedgerId = await deps.appendLedger(
      "delegate_end",
      {
        child_id: childId,
        index,
        goal: task.goal,
        status,
        summary,
        turns_used: childTurnsUsed,
        tool_calls: childToolCalls,
        usage: childUsage,
      },
      parentTurn.sessionId,
      parentTurn.turnId,
    );
    deps.emitBusEvent(
      parentTurn.sessionId,
      parentTurn.turnId,
      "delegate_end",
      { child_id: childId, index, status, summary },
      endLedgerId,
    );
  }
}
