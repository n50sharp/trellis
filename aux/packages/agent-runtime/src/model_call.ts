// The model calls of a turn: the automatic recall that feeds the first one, the stream through the core egress, retry and
// the fallback chain, and the core budget gate (v1.2.0 N11 split of loop.ts). Spec: docs/spec/05-design.md 5.1 (errors), stories E06-S05, E06-S06, E20-S02, E20-S05.
// T046 (spec 005 plan decisions 5, 6, 7): fallback chain from the profile (`model` then `fallback[]`, one pass per turn, one
// `fallback` event per move), one immediate retry on a core credential cooldown, budget stop (E_CAP_REACHED ends the turn,
// later turns fail fast).
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { AssistantMessageEventStream, type AssistantMessage, type TextContent } from "@earendil-works/pi-ai";
import { stream as anthropicStream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiStream } from "@earendil-works/pi-ai/api/openai-completions";
import { redactSecrets } from "@trellis/aux-sdk";
import type { RecallHit } from "@trellis/context";
import { busCall, type RecallHitWire } from "./bus-tools.ts";
import { budgetStopLine, budgetWarningOf, classifyProviderError, MAX_PROVIDER_RETRIES } from "./errors.ts";
import { makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";
import { runCompaction } from "./idle_capsule.ts";
import type { AgentRuntime } from "./loop.ts";
import { DEFAULT_MAX_OUTPUT } from "./model_table.ts";
import { planRecall, RECALL_LIMIT_MS, recallParams } from "./recall_query.ts";
import { readAllEvents, type ActiveTurnState, type SessionEntry, type TurnTiming } from "./session_store.ts";
import { stopTurn } from "./turn_stop.ts";
import { resolveCatalogModel, toPiModel, type CatalogModel } from "./types.ts";
import { estimateMessagesChars } from "./usage.ts";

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

// K37 (docs/e2e-effibit01/2026-12-15/k36-cut-stream.md): deepseek-v4-flash sometimes writes on after a tool call
// with a glued separator word ("cryptocurrencyThe...", "nopeThe...", "turns...") or literal "tool_result", or loops a block.
const MIN_REPEAT_BLOCK_CHARS = 16;
const REPEAT_BLOCK_THRESHOLD = 3;
const GLUED_SEPARATOR_RE = /^\s*([a-z]{2,32})((?:I(?:'[a-z]+)?|[A-Z][a-z'’-]+|OK|Done))[.!?:,]?(?:\s+\S)/;
const BARE_SEPARATOR_RE = /^\s*(cryptocurrency|nope|turns)\r?\n\s*\S/;
const TOOL_RESULT_RE = /^\s*tool_result(?=$|[^a-zA-Z]|step)/;

const positiveInt = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : undefined;

/** K36: explicit caller limit (summary/compaction) > profile limit > DEFAULT_MAX_OUTPUT (8192). */
function maxTokensFor(rt: AgentRuntime, options?: { maxTokens?: number }): number {
  const explicit = positiveInt(options?.maxTokens);
  if (explicit !== undefined) return explicit;
  const p = rt.profile as { max_tokens?: unknown; max_output?: unknown; caps?: { max_tokens?: unknown; max_output?: unknown } } | undefined;
  return (
    positiveInt(p?.max_tokens) ??
    positiveInt(p?.max_output) ??
    positiveInt(p?.caps?.max_tokens) ??
    positiveInt(p?.caps?.max_output) ??
    DEFAULT_MAX_OUTPUT
  );
}

function lineEntries(text: string): Array<{ start: number; line: string }> {
  const out: Array<{ start: number; line: string }> = [];
  let start = 0;
  for (;;) {
    const nl = text.indexOf("\n", start);
    const end = nl === -1 ? text.length : nl;
    out.push({ start, line: text.slice(start, end).replace(/\r$/, "") });
    if (nl === -1) break;
    start = nl + 1;
  }
  return out;
}

function findSeparatorOffset(text: string): { offset: number; reason: string } | undefined {
  for (const { start, line } of lineEntries(text)) {
    const glued = GLUED_SEPARATOR_RE.exec(line);
    if (glued) return { offset: start, reason: `glued separator (${glued[1]})` };
    const bare = BARE_SEPARATOR_RE.exec(text.slice(start));
    if (bare) return { offset: start, reason: `glued separator (${bare[1]})` };
    if (TOOL_RESULT_RE.test(line)) return { offset: start, reason: "literal tool_result" };
  }
  return undefined;
}

function repeatedUnits(text: string): Set<string> {
  const counts = new Map<string, number>();
  const bump = (raw: string) => {
    const t = raw.trim();
    if (t.length >= MIN_REPEAT_BLOCK_CHARS) counts.set(t, (counts.get(t) ?? 0) + 1);
  };
  for (const { line } of lineEntries(text)) bump(line);
  for (const para of text.split(/\r?\n\s*\r?\n/)) {
    if (para.includes("\n")) bump(para);
  }
  const out = new Set<string>();
  for (const [k, n] of counts) if (n >= REPEAT_BLOCK_THRESHOLD) out.add(k);
  return out;
}

function detectStreamRunaway(afterToolText: string, allText: string): string | undefined {
  const sep = findSeparatorOffset(afterToolText);
  if (sep) return `aborted reply after tool call: ${sep.reason}`;
  if (repeatedUnits(allText).size > 0) return "aborted reply after tool call: repeated block";
  return undefined;
}

/** K37 (b): a finished fused reply keeps only the text before the first separator and its first tool call. */
function sanitizeFusedMessage(msg: AssistantMessage): AssistantMessage {
  if (msg.stopReason === "error" || msg.stopReason === "aborted") return msg;
  if (!msg.content.some((b) => b.type === "toolCall")) return msg;
  const fullText = msg.content.filter((b): b is TextContent => b.type === "text").map((b) => b.text).join("\n");
  const repeats = repeatedUnits(fullText);
  const seenRepeats = new Map<string, number>();

  const kept: AssistantMessage["content"] = [];
  let keptToolCall = false;
  let cut = false;

  for (const block of msg.content) {
    if (block.type === "thinking") {
      if (!cut) kept.push(block);
    } else if (block.type === "text") {
      if (cut) continue;
      let cutAt = findSeparatorOffset(block.text)?.offset;
      if (repeats.size > 0) {
        for (const { start, line } of lineEntries(block.text)) {
          const t = line.trim();
          if (!repeats.has(t)) continue;
          const n = (seenRepeats.get(t) ?? 0) + 1;
          seenRepeats.set(t, n);
          if (n >= 2) {
            cutAt = cutAt === undefined ? start : Math.min(cutAt, start);
            break;
          }
        }
      }
      if (cutAt !== undefined) {
        cut = true;
        const head = block.text.slice(0, cutAt).trimEnd();
        if (head.length > 0) kept.push({ ...block, text: head });
        if (keptToolCall) break;
      } else {
        kept.push(block);
      }
    } else if (block.type === "toolCall") {
      if (!keptToolCall) {
        keptToolCall = true;
        kept.push(block);
        if (cut) break;
      } else if (cut) {
        break;
      } else {
        kept.push(block);
      }
    } else if (!cut) {
      kept.push(block);
    }
  }

  if (!cut) return msg;
  return { ...msg, content: kept, stopReason: msg.stopReason === "length" ? "length" : keptToolCall ? "toolUse" : msg.stopReason };
}

/**
 * K39: the reply the guard cut, up to its first tool call, or undefined when that call is not complete yet (its
 * `toolcall_end` was not seen and its argument text does not parse), so nothing half-written is ever run. Only the first call
 * is kept; the text before the separator comes from sanitizeFusedMessage.
 */
function keepUpToFirstCall(partial: AssistantMessage, ended: ReadonlySet<number>, argText: ReadonlyMap<number, string>): AssistantMessage | undefined {
  const at = partial.content.findIndex((b) => b.type === "toolCall");
  if (at === -1) return undefined;
  if (!ended.has(at)) {
    try {
      if (typeof JSON.parse(argText.get(at) ?? "") !== "object") return undefined;
    } catch {
      return undefined;
    }
  }
  return sanitizeFusedMessage({ ...partial, content: partial.content.slice(0, at + 1).map((b) => ({ ...b })), stopReason: "toolUse" });
}

function errorAssistant(m: CatalogModel, stopReason: "error" | "aborted", errorMessage: string): AssistantMessage {
  return { role: "assistant", content: [], api: m.api, provider: m.provider, model: m.id, usage: ZERO_USAGE(), stopReason, errorMessage, timestamp: Date.now() };
}

/** The session's pi stream: the turn's model through the core egress (no key here, no pi retries: the runtime retries). */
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
  const baseFetch = makeCoreFetch(rt.coreEndpoint, m.egress_profile, "model");
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const res = await baseFetch(input, init);
    if (turn) turn.lastResponseMeta = { status: res.status, headers: res.headers };
    return res;
  };
  const callerSignal = options?.signal;
  const innerAbort = new AbortController();
  const onCallerAbort = () => innerAbort.abort();
  if (callerSignal) {
    if (callerSignal.aborted) innerAbort.abort();
    else callerSignal.addEventListener("abort", onCallerAbort, { once: true });
  }
  const streamCall = m.api === "anthropic-messages" ? anthropicStream : openaiStream;
  const inner = streamCall(toPiModel(m) as never, context as never, {
    ...(options ?? {}),
    maxTokens: maxTokensFor(rt, options),
    signal: innerAbort.signal,
    apiKey: PLACEHOLDER_API_KEY,
    fetch,
    maxRetries: 0,
  });
  const outer = new AssistantMessageEventStream();
  void (async () => {
    let toolCallsSeen = 0;
    let allText = "";
    let afterToolText = "";
    let abortedByGuard: string | undefined;
    let keptReply: AssistantMessage | undefined;
    const endedCalls = new Set<number>();
    const callArgText = new Map<number, string>();
    try {
      for await (const ev of inner) {
        if (ev.type === "toolcall_start") {
          toolCallsSeen++;
          afterToolText = "";
        } else if (ev.type === "toolcall_delta") {
          callArgText.set(ev.contentIndex, (callArgText.get(ev.contentIndex) ?? "") + ev.delta);
        } else if (ev.type === "toolcall_end") {
          endedCalls.add(ev.contentIndex);
        } else if (ev.type === "text_start" && toolCallsSeen > 0) {
          afterToolText = "";
        } else if (ev.type === "text_delta" && ev.delta.length > 0) {
          allText += ev.delta;
          if (toolCallsSeen > 0) {
            afterToolText += ev.delta;
            const reason = detectStreamRunaway(afterToolText, allText);
            if (reason) {
              abortedByGuard = reason;
              keptReply = keepUpToFirstCall(ev.partial, endedCalls, callArgText);
              innerAbort.abort();
              break;
            }
          }
        } else if (ev.type === "done") {
          outer.push({ ...ev, message: sanitizeFusedMessage(ev.message) });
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
          const detail = keptReply ? `${abortedByGuard}; reply kept up to its first tool call` : abortedByGuard;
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

/** The next model of the profile chain (`model` then `fallback[]`, without duplicates) not tried this turn and in the catalog; marks skipped ids as tried. */
function nextChainModel(rt: AgentRuntime, chain: readonly string[], tried: Set<string>): CatalogModel | undefined {
  for (const id of chain) {
    if (tried.has(id)) continue;
    const m = resolveCatalogModel(rt.catalog, id);
    if (m && tried.has(m.id)) {
      tried.add(id);
      continue;
    }
    if (m) return m;
    tried.add(id);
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
      return;
    }

    // Drop the failed error AssistantMessage from agent transcript so retries/continuations stay valid
    const msgs = session.agent.state.messages;
    if (msgs.length > 0 && msgs[msgs.length - 1] === lastMsg) session.agent.state.messages = msgs.slice(0, -1);
    const nowAnswered = answers();
    if (nowAnswered > answered) retryCount = 0;
    answered = nowAnswered;

    const classified = classifyProviderError(lastMsg, {
      contextWindow: turn.effectiveModel.context_window,
      status: turn.lastResponseMeta?.status,
      headers: turn.lastResponseMeta?.headers,
      secretName: turn.effectiveModel.egress_profile || turn.effectiveModel.provider,
      fallbackChain: chain,
      triedModels,
    });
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
      const hasNext = nextChainModel(rt, chain, new Set(triedModels)) !== undefined;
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
    const nextCat = nextChainModel(rt, chain, triedModels);
    if (!nextCat) {
      stopTurn(turn, { kind: "error", error: { code: classified.code, class: "fallback", message: classified.message, hint: "Model unavailable and fallback chain exhausted." } });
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
    // The prefix stays stable: the model is told nothing; the move is recorded in the ledger only.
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
