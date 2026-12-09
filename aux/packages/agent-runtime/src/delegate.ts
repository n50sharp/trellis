// R24 batch C part 2: in-turn sub-agent runner for delegate_task (Hermes tools/delegate_tool.py pattern).
// Runs up to 3 child Agents in parallel with fresh context, own model (same as parent turn), a subset of
// the parent's tools (no nested delegation, no clarify/escalation), the parent's wall, turn and tool-call caps, and
// ledger events recorded under the parent turn. Stop / abort cancels all running children.
// v1.1.0 C18: the child Agent build lives in sub_agent.ts makeSubAgent (shared with the background agent).
// H1 (R189, Cheng 9 Dec: "No need to set token limit for the helpers"): a child has NO token cap, and its tokens do not
// count toward the parent turn's input cap (they are still `usage` events with lane "delegate" and part of the turn's
// reported usage). The wall-time cap, the child turns cap, the tool-call cap and abort stay.

import { randomUUID } from "node:crypto";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { Registry, RunContext, ToolContext } from "@trellis/tools";
import { PageViews } from "../../tools/src/page_view.ts";
import { trimPageHistory } from "./page_history.ts";
import type { DelegateChildResult, DelegateSubTask } from "../../tools/src/delegate.ts";
import { isWaitCall } from "../../tools/src/pane.ts";
import { assistantTextOf, makeSubAgent, type SubAgent } from "./sub_agent.ts";
import type { AgentCaps, CatalogModel, TurnUsageSummary } from "./types.ts";
import { addTurnUsage, emptyTurnUsage, type UsageEventPayload } from "./usage.ts";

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
  /** The parent turn's reported usage: child calls are added here (cost), but see addChildUsage. */
  turnUsage: TurnUsageSummary;
  /**
   * H1: told about each child call too, so the parent can leave child tokens out of its own input cap. Optional for
   * embedders that keep no cap.
   */
  addChildUsage?(u: UsageEventPayload): void;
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

  let child: SubAgent | undefined;
  const abortHandle = () => {
    childAc.abort();
    child?.abort();
  };
  parentTurn.childAborts.add(abortHandle);

  let childToolCalls = 0;
  let childError: string | undefined;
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

    const tools: AgentTool[] = await deps.registry.toAgentTools(childToolCtx, childToolsets);

    child = makeSubAgent({
      coreEndpoint: deps.coreEndpoint,
      model: deps.model,
      systemPrompt: buildChildSystemPrompt(),
      tools,
      signals: [childAc.signal],
      lane: "delegate",
      usageExtra: { child_id: childId },
      onUsage: (u) => deps.appendLedger("usage", u, parentTurn.sessionId, parentTurn.turnId),
      onCallUsage: (u) => {
        // reported with the parent turn (cost); H1: never part of the parent's input cap
        addTurnUsage(parentTurn.turnUsage, u);
        parentTurn.addChildUsage?.(u);
      },
      transformContext: async (messages) => {
        const { replaced, present } = trimPageHistory(messages);
        childToolCtx.pageViews!.keepOnly(present);
        return messages.map((m, i) => replaced.get(i) ?? m);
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
        // H1 (R189): no token cap for a task helper
        if (turnCtx.toolResults.length > 0 && child!.turnsUsed() >= childMaxTurns) {
          childError = `E_CAP_REACHED child turns cap (${childMaxTurns}) reached`;
          return { action: "end" };
        }
        return undefined;
      },
    });

    await child.run(buildChildUserMessage(task));
    const last = child.lastAssistant();
    childError ??= child.error();

    if (childAc.signal.aborted || last?.stopReason === "aborted") {
      status = "cancelled";
      summary = clipSummary(assistantTextOf(last) || "cancelled");
    } else if (last?.stopReason === "error" || childError) {
      status = "error";
      summary = clipSummary(childError || last?.errorMessage || "sub-agent failed");
    } else {
      status = "ok";
      summary = clipSummary(assistantTextOf(last) || "(no summary)");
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
    child?.dispose();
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
        turns_used: child?.turnsUsed() ?? 0,
        tool_calls: childToolCalls,
        usage: child?.usage ?? emptyTurnUsage(),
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
