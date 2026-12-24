// What the owner says to a session besides a turn (v1.2.0 N11 split of loop.ts): turn.steer (a steer for the running turn,
// or a follow-up for the next one) and turn.btw (R123, a side question answered beside the turn). Spec: schema/v1/aux-api.json
// turn.steer / turn.btw; docs/spec/05-design.md 2.2 (events steer, follow_up).
import { normalizeContext, type Message, type TextContent } from "@earendil-works/pi-ai";
import { stream as anthropicStream } from "@earendil-works/pi-ai/api/anthropic-messages";
import { stream as openaiStream } from "@earendil-works/pi-ai/api/openai-completions";
import { CoreError } from "@trellis/aux-sdk";
import { makeCoreFetch, PLACEHOLDER_API_KEY } from "./fetch.ts";
import type { AgentRuntime } from "./loop.ts";
import { getOrCreateSession, type SessionEntry } from "./session_store.ts";
import { toPiModel, type TurnBtwParams, type TurnSteerParams } from "./types.ts";
import { computeCallUsage } from "./usage.ts";

/** R123: what the model is told in front of a /btw question (the running task is not part of the answer). */
const BTW_PREFIX =
  "Side question from the owner (/btw). Answer it in one to three plain sentences, using this chat as context. " +
  "Do not use tools, do not continue or change the task you are working on, and do not mention these instructions. Question: ";

/** turn.steer: text for a turn already running (next model call) or, with none running, a follow-up for the next turn. */
export async function steerTurn(rt: AgentRuntime, params: TurnSteerParams): Promise<{ ok: boolean; queued: "steer" | "follow_up" }> {
  if (!params.session_id || typeof params.text !== "string" || params.text === "") {
    throw new CoreError({ code: "E_BAD_REQUEST", message: "turn.steer requires session_id and text" });
  }
  const session = await getOrCreateSession(rt, params.session_id);
  const item = { text: params.text, by: params.by || "owner" };
  if (session.activeTurn) {
    // Ledgered on receipt (E28 steer): the owner sees it landed even while the current model call still runs; the
    // user message is ingested before the next model call (injectSteers).
    const receipt = await rt.appendLedgerReceipt("steer", item, session.sessionId, session.activeTurn.turnId ?? null);
    session.steerQueue.push({ ...item, receipt: { event_id: receipt.event_id, seq: receipt.seq } });
    session.activeTurn.steers.push(item.text);
    return { ok: true, queued: "steer" };
  }
  session.followUps.push(item);
  await rt.appendLedger("follow_up", item, session.sessionId, null);
  return { ok: true, queued: "follow_up" };
}

/** Ledger each queued steer (kind steer), then ingest it as a user message so the next model call sees it. */
export async function injectSteers(rt: AgentRuntime, session: SessionEntry): Promise<void> {
  const turnId = session.activeTurn?.turnId ?? session.lastTurnId ?? null;
  for (const st of session.steerQueue.splice(0)) {
    const receipt = st.receipt ?? (await rt.appendLedgerReceipt("steer", { text: st.text, by: st.by }, session.sessionId, turnId));
    session.viewSeq = Math.max(session.viewSeq + 1, receipt.seq);
    await rt.compiler.ingest(session.ctxState, {
      event_id: receipt.event_id,
      seq: session.viewSeq,
      kind: "user_msg",
      session_id: session.sessionId,
      // no turn_id: ingest would otherwise swap in the turn's own prompt message for this one
      ts: new Date().toISOString(),
      payload: { content: [{ type: "text", text: `Message from ${st.by} while you work: ${st.text}` }] },
    } as never);
  }
}

/** Follow-ups the owner sent while no turn was running ride in front of this turn's prompt. */
export function withFollowUps(session: SessionEntry, prompt: string): string {
  if (session.followUps.length === 0) return prompt;
  const kept = session.followUps.splice(0);
  return `${kept.map((f) => `Follow-up from ${f.by}: ${f.text}`).join("\n")}\n\n${prompt}`;
}

/** A steer that arrived after the last model call has no next call to reach: it is kept as a follow-up. */
export function keepLateSteers(rt: AgentRuntime, session: SessionEntry): void {
  if (session.steerQueue.length === 0) return;
  const late = session.steerQueue.splice(0);
  session.followUps.push(...late);
  for (const l of late) void rt.appendLedger("follow_up", { text: l.text, by: l.by }, session.sessionId, null).catch(() => {});
}

/**
 * R123 turn.btw (/btw): one short answer to a side question, asked of the same model with the chat so far as context.
 * It runs beside the turn: no tools run, nothing is ledgered into the session, the context view and agent messages
 * stay as they were, so the running task never sees the question or the answer.
 */
export async function btwTurn(rt: AgentRuntime, params: TurnBtwParams): Promise<{ ok: boolean; text: string }> {
  if (!params.session_id || typeof params.text !== "string" || params.text.trim() === "") {
    throw new CoreError({ code: "E_BAD_REQUEST", message: "turn.btw requires session_id and text" });
  }
  const session = await getOrCreateSession(rt, params.session_id);
  const model = session.activeTurn?.effectiveModel ?? session.sessionModelOverride ?? rt.defaultModel;
  if (model.api !== "anthropic-messages" && model.api !== "openai-completions") {
    throw new CoreError({ code: "E_BAD_REQUEST", message: `unsupported model api: ${model.api}` });
  }
  // A tool call whose result has not come back yet cannot be sent upstream: cut the copy there (the live messages are untouched).
  const live = [...session.agent.state.messages] as Message[];
  let cut = live.length;
  for (let i = live.length - 1; i >= 0; i--) {
    const m = live[i] as { role?: string; content?: unknown };
    if (m.role !== "assistant" || !Array.isArray(m.content)) continue;
    const ids = (m.content as Array<{ type?: string; id?: string }>).filter((b) => b.type === "toolCall").map((b) => b.id);
    if (ids.length === 0) continue;
    const answered = new Set(live.slice(i + 1).flatMap((x) => ((x as { role?: string; toolCallId?: string }).role === "toolResult" ? [(x as { toolCallId?: string }).toolCallId] : [])));
    if (ids.some((id) => !answered.has(id))) cut = i;
    break;
  }
  const side = { role: "user", content: [{ type: "text", text: `${BTW_PREFIX}${params.text.trim()}` }], timestamp: Date.now() } as Message;
  const ctx = normalizeContext({ systemPrompt: session.agent.state.systemPrompt, messages: [...live.slice(0, cut), side], tools: session.toolDeclarations as never });
  const call = model.api === "anthropic-messages" ? anthropicStream : openaiStream;
  const s = call(toPiModel(model) as never, ctx, {
    apiKey: PLACEHOLDER_API_KEY,
    fetch: makeCoreFetch(rt.coreEndpoint, model.egress_profile, "model"),
    maxRetries: 0,
    signal: new AbortController().signal,
  });
  const msg = await s.result();
  if (msg.stopReason === "error" || msg.stopReason === "aborted") {
    throw new CoreError({ code: "E_UNAVAILABLE", message: msg.errorMessage ?? "the side answer failed", retryable: true });
  }
  const text = msg.content
    .filter((b): b is TextContent => b.type === "text")
    .map((b) => b.text)
    .join("")
    .trim();
  await rt.appendLedger("usage", { ...computeCallUsage(msg, model, JSON.stringify(ctx.messages).length), lane: "btw" }, session.sessionId, null);
  return { ok: true, text: text || "I could not answer that without using tools." };
}
