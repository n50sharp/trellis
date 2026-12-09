// v1.1.0 C18 (docs/78-v110-design.md 6.2 "Reuse"): the child Agent build of delegate.ts runOneChild, factored out so the
// task helpers (delegate_task) and the background agent share it: core-fetch streamFn (every model call through the core
// egress, maxRetries 0: the caller decides about retries), a tool subset with the abort chain on every tool call, usage
// counted per call and per lane (each call one `usage` ledger write, awaited before run() returns) and one abort for the
// whole chain (parent turn, caller signal, own controller).
// R189 (Cheng 9 Dec: "No need to set token limit for the helpers"): nothing here counts tokens against a limit. Callers
// keep their wall-time, turn, tool-call caps and the abort; they decide in finishTurn / beforeToolCall.
// Source: Kheira agent-runtime/src/delegate.ts runOneChild (R24 batch C), itself the Hermes delegate_tool pattern.
import { Agent, type AgentEvent, type AgentOptions, type AgentTool } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, TextContent } from "@earendil-works/pi-ai";
import { stream as anthropicStream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiStream } from "@earendil-works/pi-ai/api/openai-completions";
import { makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";
import { resolveCatalogModel, toPiModel, type CatalogModel, type TurnUsageSummary } from "./types.ts";
import { addTurnUsage, computeCallUsage, emptyTurnUsage, estimateMessagesChars, type UsageEventPayload } from "./usage.ts";

/** One signal that aborts when any of the given ones does (the abort chain). */
export function combineSignals(a: AbortSignal, b?: AbortSignal): AbortSignal {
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

/**
 * An AbortController that aborts when any parent signal aborts (or at once when one already has). dispose() detaches
 * the listeners, so a long-lived parent (the background process) does not keep one per job.
 */
export function chainAbort(...parents: Array<AbortSignal | undefined>): { controller: AbortController; dispose(): void } {
  const controller = new AbortController();
  const live = parents.filter((p): p is AbortSignal => p !== undefined);
  const onAbort = () => controller.abort();
  if (live.some((p) => p.aborted)) controller.abort();
  else for (const p of live) p.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    dispose: () => {
      for (const p of live) p.removeEventListener("abort", onAbort);
    },
  };
}

/** Every tool runs with the sub-agent's abort signal joined to the one pi passes. */
export function withAbort(tools: readonly AgentTool[], signal: AbortSignal): AgentTool[] {
  return tools.map((t) => ({ ...t, execute: (id, params, sig) => t.execute(id, params, combineSignals(signal, sig)) }));
}

/** One model call's usage event: the call usage with the sub-agent's lane and extra fields (child_id, job_id). */
export type LaneUsage = Omit<UsageEventPayload, "lane"> & { lane: string } & Record<string, unknown>;

export interface SubAgentOptions {
  coreEndpoint: string;
  model: CatalogModel;
  systemPrompt: string;
  /** The tool subset (already filtered by toolset); each one gets the abort chain. */
  tools: readonly AgentTool[];
  /** Parent signals: any of them aborting aborts the sub-agent (model fetch and tool calls). */
  signals: Array<AbortSignal | undefined>;
  /** The usage lane of every model call ("delegate", "curation", ...). */
  lane: string;
  /** Extra fields of each usage event (child_id, job_id). */
  usageExtra?: Record<string, unknown>;
  /** Ledger-first usage write per model call; run() waits for all of them. */
  onUsage(u: LaneUsage): Promise<unknown>;
  /** Each counted call, at once (before the ledger write): for the caller's totals. */
  onCallUsage?(u: UsageEventPayload): void;
  beforeToolCall?: AgentOptions["beforeToolCall"];
  finishTurn?: AgentOptions["finishTurn"];
  transformContext?: AgentOptions["transformContext"];
  /** Tests: the fetch used for model calls (default: the core egress fetch). */
  fetchFor?: (model: CatalogModel) => typeof fetch;
}

export interface SubAgent {
  readonly agent: Agent;
  /** The sub-agent's own signal (aborted by abort() or any parent). */
  readonly signal: AbortSignal;
  readonly usage: TurnUsageSummary;
  /** Model calls that answered (errors and aborts not counted). */
  turnsUsed(): number;
  lastAssistant(): AssistantMessage | undefined;
  /** The last model error message, if any. */
  error(): string | undefined;
  abort(): void;
  /** Runs one prompt to the end and waits for its usage writes. */
  run(prompt: string): Promise<void>;
  /** Detaches from the parent signals. */
  dispose(): void;
}

export function makeSubAgent(o: SubAgentOptions): SubAgent {
  const chain = chainAbort(...o.signals);
  const ac = chain.controller;
  const usage = emptyTurnUsage();
  const pending: Promise<unknown>[] = [];
  let turns = 0;
  let last: AssistantMessage | undefined;
  let error: string | undefined;
  let estimatedChars = 0;
  const fetchFor = o.fetchFor ?? ((m: CatalogModel) => makeCoreFetch(o.coreEndpoint, m.egress_profile, "model"));

  const agent = new Agent({
    initialState: { systemPrompt: o.systemPrompt, model: toPiModel(o.model), tools: withAbort(o.tools, ac.signal), messages: [] },
    getApiKey: () => PLACEHOLDER_API_KEY,
    toolExecution: "parallel",
    ...(o.transformContext ? { transformContext: o.transformContext } : {}),
    streamFn: (piModel, context, options) => {
      const model = resolveCatalogModel([o.model], piModel.id) ?? o.model;
      estimatedChars = estimateMessagesChars(context.messages);
      const call = model.api === "anthropic-messages" ? anthropicStream : openaiStream;
      return call(toPiModel(model) as never, context, {
        ...(options ?? {}),
        signal: combineSignals(ac.signal, options?.signal),
        apiKey: PLACEHOLDER_API_KEY,
        fetch: fetchFor(model),
        maxRetries: 0,
      });
    },
    ...(o.beforeToolCall ? { beforeToolCall: o.beforeToolCall } : {}),
    ...(o.finishTurn ? { finishTurn: o.finishTurn } : {}),
  });

  agent.subscribe((ev: AgentEvent) => {
    if (ev.type !== "message_end" || ev.message.role !== "assistant") return;
    const msg = ev.message as AssistantMessage;
    last = msg;
    if (msg.stopReason === "error" || msg.stopReason === "aborted") {
      if (msg.errorMessage) error = msg.errorMessage;
      return;
    }
    turns++;
    const call = computeCallUsage(msg, o.model, estimatedChars);
    addTurnUsage(usage, call);
    o.onCallUsage?.(call);
    pending.push(o.onUsage({ ...call, ...(o.usageExtra ?? {}), lane: o.lane }).catch(() => undefined));
  });

  const abort = () => {
    ac.abort();
    agent.abort();
  };

  return {
    agent,
    signal: ac.signal,
    usage,
    turnsUsed: () => turns,
    lastAssistant: () => last,
    error: () => error,
    abort,
    async run(prompt: string) {
      try {
        await agent.prompt(prompt);
      } finally {
        await Promise.allSettled(pending);
      }
    },
    dispose: () => chain.dispose(),
  };
}

/** Text of an assistant message. */
export function assistantTextOf(msg: AssistantMessage | undefined): string {
  if (!msg) return "";
  return msg.content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("");
}
