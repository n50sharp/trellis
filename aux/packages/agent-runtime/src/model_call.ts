// The model calls of a turn: the automatic recall that feeds the first one, the stream through the core egress, retry and
// the fallback chain, and the core budget gate (v1.2.0 N11 split of loop.ts). Spec: docs/spec/05-design.md 5.1 (errors), stories E06-S05, E06-S06, E20-S02, E20-S05.
// T046 (spec 005 plan decisions 5, 6, 7): fallback chain from the profile (`model` then `fallback[]`, one pass per turn, one
// `fallback` event per move), one immediate retry on a core credential cooldown, budget stop (E_CAP_REACHED ends the turn,
// later turns fail fast). V13J: a model with a reasoning effort is called through pi's streamSimple, the call that maps `reasoning`.
// v1.4.0 cu17a: vision_analyze asks here too (lookAtPicture), with the turn's model and the same client; there is no second one.
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AssistantMessageEventStream, normalizeContext, type AssistantMessage, type AssistantMessageEvent } from "@earendil-works/pi-ai";
import * as anthropicApi from "@earendil-works/pi-ai/api/anthropic-messages";
import * as openaiApi from "@earendil-works/pi-ai/api/openai-completions";
import { redactSecrets } from "@trellis/aux-sdk";
import type { RecallHit } from "@trellis/context";
import type { ModelVisionOptions } from "@trellis/tools";
import { busCall, type RecallHitWire } from "./bus-tools.ts";
import { budgetStopLine, budgetWarningOf, classifyProviderError, CLAUDE_PLAN_PROFILE, claudeUpstreamLog, MAX_PROVIDER_RETRIES } from "./errors.ts";
import { makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";
import { runCompaction } from "./idle_capsule.ts";
import type { AgentRuntime } from "./loop.ts";
import { DEFAULT_MAX_OUTPUT } from "./model_table.ts";
import { planRecall, RECALL_LIMIT_MS, recallParams } from "./recall_query.ts";
import { readAllEvents, type ActiveTurnState, type SessionEntry, type TurnTiming } from "./session_store.ts";
import { stopTurn } from "./turn_stop.ts";
import { reasoningEffortOf, resolveCatalogModel, toPiModel, type CatalogModel } from "./types.ts";
import { computeCallUsage, estimateMessagesChars } from "./usage.ts";

/** Lane name of the main conversation in `fallback` events. */
export const MAIN_LANE = "main";

/** A core budget stop (E_CAP_REACHED): the period it holds for and the one line the owner gets. */
export interface BudgetStop {
  period: string;
  budget?: Record<string, unknown>;
  line: string;
}

/** The usage of a message no model call produced (a rebuilt or a closing message, an unsupported api). */
export const ZERO_USAGE = (): AssistantMessage["usage"] => ({
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
});

const periodKey = (period: string, d: Date): string => {
  const ym = `${d.getFullYear()}-${d.getMonth() + 1}`;
  return period === "month" ? ym : `${ym}-${d.getDate()}`;
};

// K44 (K43): any non-space text after a tool call cuts the reply; back-to-back parallel calls with only whitespace between are kept.
const positiveInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;

/** K36, V13F: explicit caller limit (summary/compaction) > profile limit > the model's models.toml max_output > DEFAULT_MAX_OUTPUT. */
function maxTokensFor(rt: AgentRuntime, m: CatalogModel, options?: { maxTokens?: number }): number {
  const explicit = positiveInt(options?.maxTokens);
  if (explicit !== undefined) return explicit;
  const p = rt.profile as { max_tokens?: unknown; max_output?: unknown; caps?: { max_tokens?: unknown; max_output?: unknown } } | undefined;
  return (
    positiveInt(p?.max_tokens) ??
    positiveInt(p?.max_output) ??
    positiveInt(p?.caps?.max_tokens) ??
    positiveInt(p?.caps?.max_output) ??
    positiveInt(m.max_output) ??
    DEFAULT_MAX_OUTPUT
  );
}

// V13F (docs/v1.3.0/k53-osiris-answer-gap.md): a model can spend its whole output room thinking. A turn asks once more, with NUDGE.
const NUDGE = "Your last reply ran out of room while thinking. Answer the owner now in plain text, briefly, from what you already read.";

/** The turns that asked once more, each with its `turnsUsed` at that moment: NUDGE rides until the next reply (and its retries). */
const nudgedAt = new WeakMap<ActiveTurnState, number>();

const isEmptyReply = (msg: AssistantMessage): boolean =>
  !msg.content.some((b) => b.type === "toolCall" || (b.type === "text" && /\S/.test(b.text)));

/** What a nudged turn sends: no thinking-only replies, and NUDGE as the last line of the one extra request. */
function withNudge(context: Parameters<StreamFn>[1], turn: ActiveTurnState | undefined): Parameters<StreamFn>[1] {
  const at = turn && nudgedAt.get(turn);
  if (at === undefined) return context;
  const messages = context.messages.filter((msg) => msg.role !== "assistant" || !isEmptyReply(msg));
  if (turn!.turnsUsed === at) messages.push({ role: "user", content: NUDGE, timestamp: Date.now() });
  return { ...context, messages };
}

function isToolCallComplete(index: number, ended: ReadonlySet<number>, argText: ReadonlyMap<number, string>): boolean {
  if (ended.has(index)) return true;
  try {
    const parsed: unknown = JSON.parse(argText.get(index) ?? "");
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

/**
 * K44: keeps thinking and pre-call text before the first tool call (trimmed to `preToolTextLen` when tracked) and the
 * tool calls before the first post-call non-space text, dropping post-call text/thinking and incomplete calls.
 */
function trimReply(
  msg: AssistantMessage,
  preToolTextLen?: ReadonlyMap<number, number>,
  isCallComplete?: (index: number) => boolean,
): AssistantMessage {
  if (msg.stopReason === "error" || msg.stopReason === "aborted") return msg;
  if (!msg.content.some((b) => b.type === "toolCall")) return msg;

  let changed = false;
  let sawToolCall = false;
  const kept: AssistantMessage["content"] = [];
  for (let i = 0; i < msg.content.length; i++) {
    const block = msg.content[i]!;
    if (block.type === "toolCall") {
      sawToolCall = true;
      if (isCallComplete && !isCallComplete(i)) {
        changed = true;
        continue;
      }
      kept.push({ ...block });
    } else if (block.type === "text") {
      if (!sawToolCall) {
        const limit = preToolTextLen?.get(i);
        if (limit !== undefined && block.text.length > limit) {
          changed = true;
          const head = block.text.slice(0, limit);
          if (head.length > 0) kept.push({ ...block, text: head });
          continue;
        }
        kept.push(block);
      } else {
        changed = true;
        if (/\S/.test(block.text)) break;
      }
    } else if (!sawToolCall) {
      kept.push(block);
    } else {
      changed = true;
    }
  }

  if (!changed) return msg;
  return { ...msg, content: kept, stopReason: msg.stopReason === "length" ? "length" : "toolUse" };
}

/** K44: a finished reply keeps pre-call text and the tool calls before the first post-call non-space text. */
export function sanitizeFusedMessage(msg: AssistantMessage, preToolTextLen?: ReadonlyMap<number, number>): AssistantMessage {
  return trimReply(msg, preToolTextLen);
}

/**
 * K39 + K44: the reply the guard cut, keeping pre-call thinking/text and every complete tool call before the cut, or
 * undefined when no tool call is complete yet (`toolcall_end` seen or argument text parses as a JSON object).
 */
function keepCallsBeforeText(
  partial: AssistantMessage,
  ended: ReadonlySet<number>,
  argText: ReadonlyMap<number, string>,
  preToolTextLen: ReadonlyMap<number, number>,
): AssistantMessage | undefined {
  const clean = trimReply(
    { ...partial, content: partial.content.map((b) => ({ ...b })), stopReason: "toolUse" },
    preToolTextLen,
    (i) => isToolCallComplete(i, ended, argText),
  );
  return clean.content.some((b) => b.type === "toolCall") ? clean : undefined;
}

function errorAssistant(m: CatalogModel, stopReason: "error" | "aborted", errorMessage: string): AssistantMessage {
  return { role: "assistant", content: [], api: m.api, provider: m.provider, model: m.id, usage: ZERO_USAGE(), stopReason, errorMessage, timestamp: Date.now() };
}

/** One request to `m` through the core egress: the only model client of a turn (no key here, no pi retries: the runtime retries). */
function openStream(
  rt: AgentRuntime,
  m: CatalogModel,
  context: unknown,
  options: Parameters<StreamFn>[2],
  onResponse: (meta: { status: number; headers: Headers }) => void,
): AsyncIterable<AssistantMessageEvent> & { result(): Promise<AssistantMessage> } {
  const baseFetch = makeCoreFetch(rt.coreEndpoint, m.egress_profile, "model");
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const res = await baseFetch(input, init);
    onResponse({ status: res.status, headers: res.headers });
    return res;
  };
  const api = m.api === "anthropic-messages" ? anthropicApi : openaiApi;
  const reasoning = reasoningEffortOf(m);
  return (reasoning ? api.streamSimple : api.stream)(toPiModel(m) as never, context as never, {
    ...(options ?? {}),
    ...(reasoning ? { reasoning } : {}),
    maxTokens: maxTokensFor(rt, m, options),
    apiKey: PLACEHOLDER_API_KEY,
    fetch,
    maxRetries: 0,
  });
}

/** The model a session is on now: the running turn's, else the one chosen for the session, else the agent's. */
export function modelOfSession(rt: AgentRuntime, sessionId: string): CatalogModel {
  const s = rt.sessions.get(sessionId);
  return s?.activeTurn?.effectiveModel ?? s?.sessionModelOverride ?? rt.defaultModel;
}

type Look = ModelVisionOptions<CatalogModel>["look"];

/** vision_analyze's question about one picture, asked once: no retry and no other model. The call has its own `usage` event (lane "vision"). */
export async function lookAtPicture(rt: AgentRuntime, m: CatalogModel, { image, question, sessionId, turnId, signal }: Parameters<Look>[1]): ReturnType<Look> {
  const context = normalizeContext({
    messages: [{ role: "user", content: [{ type: "image", data: image.base64, mimeType: image.mediaType }, { type: "text", text: question }], timestamp: Date.now() }],
  });
  let meta: { status: number; headers: Headers } | undefined;
  const msg = await openStream(rt, m, context, signal ? { signal } : {}, (r) => (meta = r)).result();
  if (msg.stopReason === "error" || msg.stopReason === "aborted") {
    const raw = msg.errorMessage ?? msg.stopReason;
    if (!onClaudePlan(m)) return { error: raw, status: meta?.status };
    console.error(claudeUpstreamLog(rt.agentId, m.id, meta?.status, raw));
    const { message } = classifyProviderError(msg, { status: meta?.status, headers: meta?.headers, secretName: CLAUDE_PLAN_PROFILE, modelId: m.id, fallbackChain: [], triedModels: new Set() });
    return { error: message, status: meta?.status };
  }
  await rt.appendLedger("usage", { ...computeCallUsage(msg, m, question.length), lane: "vision" }, sessionId, turnId ?? null);
  return { text: msg.content.map((b) => (b.type === "text" ? b.text : "")).join("").trim() };
}

/** The session's pi stream: the turn's model through the core egress. */
export function modelStream(rt: AgentRuntime, entry: SessionEntry, ...[model, context, options]: Parameters<StreamFn>): AssistantMessageEventStream {
  const turn = entry.activeTurn;
  const m = turn?.effectiveModel ?? resolveCatalogModel(rt.catalog, model.id) ?? entry.sessionModelOverride ?? rt.defaultModel;
  if (m.api !== "anthropic-messages" && m.api !== "openai-completions") {
    const errStream = new AssistantMessageEventStream();
    queueMicrotask(() => {
      errStream.push({ type: "error", reason: "error", error: errorAssistant(m, "error", `unsupported model api: ${m.api}`) });
    });
    return errStream;
  }
  if (turn) {
    turn.lastEstimatedInputChars = estimateMessagesChars(context.messages);
    turn.lastResponseMeta = undefined;
  }
  const callerSignal = options?.signal;
  const innerAbort = new AbortController();
  const onCallerAbort = () => innerAbort.abort();
  if (callerSignal) {
    if (callerSignal.aborted) innerAbort.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  const inner = openStream(rt, m, withNudge(context, turn), { ...(options ?? {}), signal: innerAbort.signal }, (meta) => {
    if (turn) turn.lastResponseMeta = meta;
  });
  const outer = new AssistantMessageEventStream();
  void (async () => {
    let toolCallsSeen = 0;
    let abortedByGuard: string | undefined;
    let keptReply: AssistantMessage | undefined;
    const endedCalls = new Set<number>();
    const callArgText = new Map<number, string>();
    const preToolTextLen = new Map<number, number>();
    try {
      for await (const ev of inner) {
        if (ev.type === "toolcall_start") {
          toolCallsSeen++;
        } else if (ev.type === "toolcall_delta") {
          callArgText.set(ev.contentIndex, (callArgText.get(ev.contentIndex) ?? "") + ev.delta);
        } else if (ev.type === "toolcall_end") {
          endedCalls.add(ev.contentIndex);
        } else if (ev.type === "text_start") {
          if (toolCallsSeen === 0) preToolTextLen.set(ev.contentIndex, 0);
        } else if (ev.type === "text_delta" && ev.delta.length > 0) {
          if (toolCallsSeen === 0) {
            const block = ev.partial.content[ev.contentIndex];
            preToolTextLen.set(
              ev.contentIndex,
              block?.type === "text" ? block.text.length : (preToolTextLen.get(ev.contentIndex) ?? 0) + ev.delta.length,
            );
          } else if (/\S/.test(ev.delta)) {
            abortedByGuard = "aborted reply after tool call: extra text";
            keptReply = keepCallsBeforeText(ev.partial, endedCalls, callArgText, preToolTextLen);
            innerAbort.abort();
            break;
          }
        } else if (ev.type === "done") {
          const clean = sanitizeFusedMessage(ev.message, preToolTextLen);
          const reason = clean !== ev.message ? (clean.stopReason === "length" ? "length" : "toolUse") : ev.reason;
          outer.push({ ...ev, reason, message: clean });
          outer.end();
          return;
        } else if (ev.type === "error") {
          if (abortedByGuard) break;
          outer.push(ev);
          outer.end();
          return;
        }
        outer.push(ev);
      }
      if (abortedByGuard && !callerSignal?.aborted) {
        try {
          const keptCount = keptReply ? keptReply.content.filter((b) => b.type === "toolCall").length : 0;
          const detail = keptReply
            ? `${abortedByGuard}; reply kept up to ${keptCount === 1 ? "its first tool call" : `${keptCount} complete tool calls`}`
            : abortedByGuard;
          await rt.appendLedger?.("guard_notice", { kind: "loop", detail }, turn?.sessionId ?? entry.sessionId, turn?.turnId ?? null);
        } catch {
          // best-effort ledger note; the turn proceeds
        }
        if (keptReply) outer.push({ type: "done", reason: "toolUse", message: keptReply });
        else outer.push({ type: "error", reason: "error", error: errorAssistant(m, "error", `stream was interrupted: ${abortedByGuard}`) });
        outer.end();
        return;
      }
      if (callerSignal?.aborted) {
        outer.push({ type: "error", reason: "aborted", error: errorAssistant(m, "aborted", "Request was aborted") });
      }
      outer.end();
    } catch (err) {
      const reason = callerSignal?.aborted ? "aborted" : "error";
      outer.push({ type: "error", reason, error: errorAssistant(m, reason, err instanceof Error ? err.message : String(err)) });
      outer.end();
    } finally {
      callerSignal?.removeEventListener("abort", onCallerAbort);
    }
  })();
  return outer;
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

const onClaudePlan = (m: CatalogModel) => (m.egress_profile || m.provider) === CLAUDE_PLAN_PROFILE;

/**
 * The next model of the profile chain (`model` then `fallback[]`, without duplicates) not tried this turn and in the catalog; marks unknown ids as tried.
 * A call on the owner's Claude plan moves only to another model on that plan: never silently to a paid provider (K54).
 */
function nextChainModel(rt: AgentRuntime, chain: readonly string[], tried: Set<string>, current: CatalogModel): CatalogModel | undefined {
  for (const id of chain) {
    if (tried.has(id)) continue;
    const m = resolveCatalogModel(rt.catalog, id);
    if (m && tried.has(m.id)) {
      tried.add(id);
      continue;
    }
    if (!m) tried.add(id);
    else if (!onClaudePlan(current) || onClaudePlan(m)) return m;
  }
  return undefined;
}

/** Runs the turn's model calls: retries, credential rotation, compression and fallback moves; sets turn.stop when it fails. */
export async function executeWithRetryAndFallback(rt: AgentRuntime, session: SessionEntry, turn: ActiveTurnState, text: string): Promise<void> {
  const chain = [...new Set([rt.profile.model, ...(rt.profile.fallback ?? [])].filter((id) => id))];
  const triedModels = new Set<string>([turn.effectiveModel.id]);
  // K35: the retry budget is per model request, not per turn: a turn makes many model calls, so it restarts once the model answered since the last failure
  const answers = () => session.agent.state.messages.filter((m) => m.role === "assistant" && m.stopReason !== "error").length;
  let answered = answers();
  let retryCount = 0;
  let rotateRetried = false;
  let compressRetried = false;
  let firstRun = true;
  // a reply that is not kept leaves the agent transcript, so agent.continue() stays valid
  const dropReply = (msg: AssistantMessage) => {
    const msgs = session.agent.state.messages;
    if (msgs.at(-1) === msg) session.agent.state.messages = msgs.slice(0, -1);
  };

  for (;;) {
    // R181: a stop (the wall cap, a cancel) came between two model calls (a retry wait, a fallback move): no new call starts
    if (turn.stop) return;
    turn.lastAssistantMsg = undefined;
    if (firstRun) {
      firstRun = false;
      await session.agent.prompt(text);
    } else {
      await session.agent.continue();
    }
    if (turn.stop) return;
    const lastMsg = turn.lastAssistantMsg as AssistantMessage | undefined;
    if (!lastMsg || lastMsg.stopReason !== "error") {
      // aborted with no stop set: the owner cancelled (a cap sets its stop before it aborts)
      if (lastMsg?.stopReason === "aborted") stopTurn(turn, { kind: "cancelled" });
      if (!lastMsg || lastMsg.stopReason === "aborted" || !isEmptyReply(lastMsg)) return;
      // V13F: no text and no call is not 'done': one more request after a length stop, then the honest line
      if (nudgedAt.has(turn)) {
        stopTurn(turn, { kind: "no_answer" });
        return;
      }
      if (lastMsg.stopReason !== "length") return;
      nudgedAt.set(turn, turn.turnsUsed);
      dropReply(lastMsg);
      continue;
    }

    dropReply(lastMsg);
    const nowAnswered = answers();
    if (nowAnswered > answered) retryCount = 0;
    answered = nowAnswered;

    const classified = classifyProviderError(lastMsg, {
      contextWindow: turn.effectiveModel.context_window,
      status: turn.lastResponseMeta?.status,
      headers: turn.lastResponseMeta?.headers,
      secretName: turn.effectiveModel.egress_profile || turn.effectiveModel.provider,
      modelId: turn.effectiveModel.id,
      fallbackChain: chain,
      triedModels,
    });
    if (turn.effectiveModel.egress_profile === CLAUDE_PLAN_PROFILE) {
      console.error(claudeUpstreamLog(rt.agentId, turn.effectiveModel.id, turn.lastResponseMeta?.status, lastMsg.errorMessage || ""));
    }
    const warning = budgetWarningOf(lastMsg);
    if (warning) await noteBudgetWarning(rt, turn, warning);

    if (classified.kind === "core_passthrough") {
      stopTurn(turn, { kind: "error", error: { code: classified.code, message: classified.message, hint: classified.hint } });
      return;
    }
    if (classified.kind === "budget_stop") {
      // No retry, no fallback: the core refuses every model call until the owner raises the limit.
      const budget = classified.budget ? { budget: classified.budget } : {};
      stopTurn(turn, { kind: "budget", period: classified.period, ...budget, line: budgetStopLine(classified.period), fresh: true });
      return;
    }

    let moveReason: string | undefined;
    if (classified.class === "rotate_credential" && classified.cooldown) {
      if (!rotateRetried) {
        // The core already cooled the credential down; an immediate retry gets the next one in its pool.
        rotateRetried = true;
        continue;
      }
      moveReason = `credential rotation failed twice: ${classified.message}`;
    }
    if (classified.class === "retry") {
      const hasNext = nextChainModel(rt, chain, new Set(triedModels), turn.effectiveModel) !== undefined;
      if (classified.overloaded && hasNext) {
        moveReason = `provider overloaded: ${classified.message}`;
      } else if (retryCount < MAX_PROVIDER_RETRIES) {
        retryCount++;
        const defaultDelay = rt.retryBackoffsMs[retryCount - 1] ?? rt.retryBackoffsMs.at(-1) ?? 4000;
        if (!(await sleepWithAbort(classified.retryAfterMs ?? defaultDelay, turn.abortController.signal))) {
          stopTurn(turn, { kind: "cancelled" }); // a cap that aborted the wait keeps its own, stronger stop
          return;
        }
        continue;
      } else if (classified.overloaded || (classified.status !== undefined && classified.status >= 500)) {
        moveReason = `${classified.status ?? "5xx"} after ${retryCount} retries: ${classified.message}`;
      }
    }
    if (classified.class === "compress" && !compressRetried) {
      compressRetried = true;
      const comp = await runCompaction(rt, session, { trigger: "manual", force: true, turnId: turn.turnId });
      if (comp.status === "compacted" || comp.status === "pruned") continue;
    }
    if (classified.class === "fallback") moveReason = `model unavailable: ${classified.message}`;

    if (moveReason === undefined) {
      stopTurn(turn, { kind: "error", error: { code: classified.code, class: classified.class, message: classified.message, hint: classified.hint } });
      return;
    }
    const nextCat = nextChainModel(rt, chain, triedModels, turn.effectiveModel);
    if (!nextCat) {
      const stop = onClaudePlan(turn.effectiveModel)
        ? {
            message: `Claude did not answer on your plan. Kheira did not switch to a paid provider. Try again later, or pick another model yourself. (Claude said: ${classified.message})`,
            hint: "Try again later, or pick another model yourself.",
          }
        : { message: classified.message, hint: "Model unavailable and fallback chain exhausted." };
      stopTurn(turn, { kind: "error", error: { code: classified.code, class: "fallback", ...stop } });
      return;
    }
    const prevId = turn.effectiveModel.id;
    turn.effectiveModel = nextCat;
    rt.compiler.setBudget(rt.budgetOf(nextCat)); // B is the new model's; the next call's preflight compacts if needed
    session.sessionModelOverride = nextCat;
    session.agent.state.model = toPiModel(nextCat);
    triedModels.add(nextCat.id);
    retryCount = 0;
    rotateRetried = false;
    // The messages stay the same; the next call's system text names the new model (md0-a, last line, session_store.ts
    // withModelLine), so only that line changes. The move itself is recorded in the ledger.
    const reason = redactSecrets(moveReason).slice(0, 500);
    await rt.appendLedger("fallback", { lane: MAIN_LANE, from: prevId, to: nextCat.id, class: "fallback", reason }, turn.sessionId, turn.turnId);
    await rt.appendLedger("model_change", { scope: "session", from: prevId, to: nextCat.id }, turn.sessionId, turn.turnId);
  }
}

/** True while a core budget stop holds: until its period rolls over or a later budget_state clears it. */
export async function stillBudgetStopped(rt: AgentRuntime): Promise<boolean> {
  const b = rt.budgetStopped;
  if (!b) return false;
  if (periodKey(b.period, b.at) !== periodKey(b.period, new Date())) {
    rt.budgetStopped = undefined;
    return false;
  }
  try {
    for (const ev of await readAllEvents(rt, { kinds: ["budget_state"] }, b.afterSeq + 1)) {
      const p = (ev.payload && typeof ev.payload === "object" ? ev.payload : {}) as Record<string, unknown>;
      if (p.period !== b.period || p.state === "stopped") continue;
      if (b.period === "day" && p.agent_id !== rt.agentId && ev.agent_id !== rt.agentId) continue;
      rt.budgetStopped = undefined;
      return false;
    }
  } catch {
    // the ledger cannot say the budget cleared: stay stopped
  }
  return true;
}

/** Remembers a fresh budget stop, so later turns fail fast; `afterSeq` is the ledger seq of its guard_notice. */
export function noteBudgetStop(rt: AgentRuntime, b: BudgetStop, afterSeq: number): void {
  rt.budgetStopped = { period: b.period, ...(b.budget ? { budget: b.budget } : {}), line: b.line, afterSeq, at: new Date() };
}

/** One guard notice per budget period in warning state. */
async function noteBudgetWarning(rt: AgentRuntime, turn: ActiveTurnState, w: { period: string; budget?: Record<string, unknown> }): Promise<void> {
  const key = `${w.period}:${periodKey(w.period, new Date())}`;
  if (rt.budgetWarned.has(key)) return;
  rt.budgetWarned.add(key);
  const spent = typeof w.budget?.spent_usd === "number" ? w.budget.spent_usd : undefined;
  const limit = typeof w.budget?.limit_usd === "number" ? w.budget.limit_usd : undefined;
  const detail = `Budget warning for ${w.period}` + (spent !== undefined && limit !== undefined ? `: spent ${spent} of ${limit} USD` : "");
  await rt.guardNotice(turn, { kind: "budget", detail }, w.budget ? { budget: w.budget } : {});
}


/** R200 F3: one automatic memory.recall, at most RECALL_LIMIT_MS. Never rejects: the turn decides what a failure means. */
export async function startRecall(rt: AgentRuntime, text: string, prevUserText: string | undefined, sessionId: string, timing: TurnTiming): Promise<{ hits: RecallHitWire[] } | { error: unknown }> {
  const start = performance.now();
  try {
    const plan = planRecall(text, prevUserText !== undefined ? { prevUserText } : {});
    const { k, max_tokens } = rt.resolved.context.retrieval;
    const r = await busCall<{ hits?: RecallHitWire[] }>(rt.bus, "memory.recall", recallParams(plan, { k, max_tokens, session_id: sessionId }), RECALL_LIMIT_MS);
    return { hits: r.hits ?? [] };
  } catch (error) {
    return { error };
  } finally {
    timing.recallMs = Math.max(0, Math.round(performance.now() - start));
  }
}

/** The recall result as the turn's retrieval. A failed recall says so once per session (guard notice); the turn goes on without. */
export async function recallHits(rt: AgentRuntime, session: SessionEntry, turn: ActiveTurnState, r: { hits: RecallHitWire[] } | { error: unknown }): Promise<RecallHit[] | undefined> {
  if ("error" in r) {
    if (!session.retrievalGuardEmitted) {
      session.retrievalGuardEmitted = true;
      const why = r.error instanceof Error ? r.error.message : String(r.error);
      await rt.guardNotice(turn, { kind: "unavailable", detail: `memory.recall unavailable (${why}); proceeding without automatic retrieval` });
    }
    return undefined;
  }
  if (r.hits.length === 0) return undefined;
  turn.recallIds = r.hits.map((h) => h.ref);
  return r.hits.map((h) => {
    const hit: RecallHit = { id: h.ref, text: h.text, source: h.source === "capsule" ? "past episode" : "memory" };
    if (typeof h.valid_from === "string" && h.valid_from !== "") hit.valid_from = h.valid_from;
    if (typeof h.confidence === "number") hit.confidence = h.confidence;
    if (typeof h.importance === "number") hit.importance = h.importance;
    return hit;
  });
}
