// Compaction of a session's live view and the idle session capsule (v1.2.0 N11 split of loop.ts).
// Spec: docs/spec/05-design.md 6.1 (context compiler: T2 epoch boundary, T3 after a turn, T4 idle capsule), story E19-S04.
// R82-C1: SESSION_IDLE_MS after a turn the capsule is made in the background, never in front of the owner's reply.
// C18: context.handover runs background/handover_job.ts, the same body as the background agent's `handover` job.
import { CoreError, redactSecrets } from "@trellis/aux-sdk";
import { compact, decide, systemText, type Capsule, type CompactionResult, type Trigger } from "@trellis/context";
import type { Message } from "@earendil-works/pi-ai";
import { capsuleFromEvent, runHandoverJob } from "./background/handover_job.ts";
import { makeLaneSummarize } from "./lane.ts";
import type { AgentRuntime } from "./loop.ts";
import { readAllEvents, type IdleCapsuleRun, type SessionEntry } from "./session_store.ts";

/** A capsule only pays when the view is bigger than the capsule itself (segment_tokens, 3k by default). */
const IDLE_CAPSULE_MIN_TOKENS = 3_000;

type LedgerRow = { kind: string; session_id?: string | null; payload: Record<string, unknown>; sensitivity: string };

/** The compaction lane's summarizer; its usage is ledgered with the session and turn given. */
function compactionSummarize(rt: AgentRuntime, sessionId: string | null, turnId: string | null) {
  return makeLaneSummarize({
    lane: "compaction",
    config: rt.resolved.lanes.compaction,
    catalog: rt.catalog,
    coreEndpoint: rt.coreEndpoint,
    onUsage: async (u) => {
      await rt.appendLedger("usage", u, sessionId, turnId);
    },
  });
}

/** Ledger rows of a compaction or handover, as this agent's (session and turn as given). */
function appendRows(rt: AgentRuntime, events: LedgerRow[], sessionId: string | null, turnId: string | null) {
  return rt.core.ledgerAppend(
    events.map((ev) => ({
      kind: ev.kind,
      agent_id: rt.agentId,
      session_id: ev.session_id ?? sessionId,
      turn_id: turnId,
      sensitivity: (ev.sensitivity as "public" | "internal" | "secret") ?? "internal",
      payload: ev.payload,
    })),
  );
}

/** Every capsule this agent made, oldest first. */
export async function readAgentCapsules(rt: AgentRuntime): Promise<Array<{ seq: number; tsMs: number; capsule: Capsule }>> {
  const capsules: Array<{ seq: number; tsMs: number; capsule: Capsule }> = [];
  for (const ev of await readAllEvents(rt, { agent_id: rt.agentId, kinds: ["capsule_created"] })) {
    const cap = capsuleFromEvent(ev);
    const tsMs = Date.parse(ev.ts);
    if (cap) capsules.push({ seq: ev.seq, tsMs: Number.isFinite(tsMs) ? tsMs : 0, capsule: cap });
  }
  return capsules;
}

/**
 * Check before EVERY model call (Hermes agent/turn_preflight.py): B is recomputed for the model about to answer (a turn
 * that fell back to another model has another window), and when the next request would exceed B the session is
 * compacted first, in the middle of the turn.
 */
export async function preflight(rt: AgentRuntime, session: SessionEntry): Promise<void> {
  const turn = session.activeTurn;
  if (!turn || session.ctxState.items.length === 0) return;
  rt.compiler.setBudget(rt.budgetOf(turn.effectiveModel));
  const retrieval = (turn.currentTurnInput?.retrieval ?? []).reduce((n, h) => n + rt.compiler.config.countTokens(h.text), 0);
  if (rt.compiler.liveTokens(session.ctxState) + retrieval <= rt.compiler.config.budget) return;
  try {
    await runCompaction(rt, session, { trigger: "T2", force: true, turnId: turn.turnId });
  } catch {
    // compaction could not run: the request goes out and the provider's overflow path (errors.ts) takes over
  }
}

/**
 * The compaction decision at a turn's edge: at its start with the idle time since the last turn (T2 epoch boundary when
 * idle >= 5 min), after it with none (T3). d.action "session_capsule" (idle >= 30 min) is made by the idle timer, never here:
 * a summary call at turn start would put the owner's reply behind it.
 */
export async function compactAtTurnEdge(rt: AgentRuntime, session: SessionEntry, turnId: string, idleMs: number, trigger: Trigger): Promise<void> {
  if (session.ctxState.items.length === 0) return;
  const d = decide(rt.compiler.liveTokens(session.ctxState), rt.compiler.config.budget, idleMs, false);
  if (d.action === "compact" && d.immediate) await runCompaction(rt, session, { trigger: d.trigger ?? trigger, turnId });
}

export async function runCompaction(
  rt: AgentRuntime,
  session: SessionEntry,
  opts: { trigger: Trigger; force?: boolean; turnId?: string; coverAll?: boolean; shouldAbort?: () => boolean },
): Promise<CompactionResult> {
  let compactionLedgerId = "";
  const res = await compact(session.ctxState, {
    summarize: compactionSummarize(rt, session.sessionId, opts.turnId ?? null),
    append: async (events: LedgerRow[]) => {
      const receipts = await appendRows(rt, events, session.sessionId, opts.turnId ?? null);
      const compIdx = events.findIndex((e) => e.kind === "compaction");
      if (compIdx >= 0) compactionLedgerId = receipts[compIdx]?.event_id ?? "";
    },
    redact: redactSecrets,
    trigger: opts.trigger,
    force: opts.force,
    ...(opts.coverAll ? { coverAll: true } : {}),
    ...(opts.shouldAbort ? { shouldAbort: opts.shouldAbort } : {}),
    model: rt.resolved.lanes.compaction.model,
  });
  if (res.status === "compacted" && res.compaction) {
    // the agent's transcript follows the compacted view
    const sysMsg = {
      role: "system",
      content: systemText(session.ctxState.prefixParts),
      ...(session.toolDeclarations.length > 0 ? { toolsAdded: session.toolDeclarations } : {}),
      timestamp: 0,
    } as unknown as Message;
    session.agent.state.messages = [sysMsg, ...session.ctxState.items.map((i) => i.message)];
    const { capsule_id, covers, tokens_before, tokens_after } = res.compaction;
    rt.emitBusEvent(session.sessionId, opts.turnId ?? session.lastTurnId ?? "", "compaction", { capsule_id, covers, tokens_before, tokens_after }, compactionLedgerId || undefined);
  }
  return res;
}

/** R82-C1: (re)starts the idle clock of a session; SESSION_IDLE_MS after its last turn the capsule is made. */
export function armIdleCapsule(rt: AgentRuntime, session: SessionEntry): void {
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = undefined;
  if (!(rt.idleCapsuleMs > 0) || rt.sessions.get(session.sessionId) !== session) return;
  const timer = setTimeout(() => {
    if (session.idleTimer === timer) session.idleTimer = undefined;
    void runIdleCapsule(rt, session);
  }, rt.idleCapsuleMs);
  timer.unref();
  session.idleTimer = timer;
}

/** R82-C1: a turn starts. Cancels the timer and any summary still running; returns that run so the turn can wait if it is committing. */
export function stopIdleCapsule(session: SessionEntry): IdleCapsuleRun | undefined {
  if (session.idleTimer) clearTimeout(session.idleTimer);
  session.idleTimer = undefined;
  const run = session.idleCapsule;
  if (run && !run.committing) run.cancelled = true;
  return run;
}

/**
 * R82-C1 (T4): the owner has been away SESSION_IDLE_MS, so the provider cache is cold. Make the session capsule
 * now, in the background, and start a new epoch of capsule + frozen prefix, so the next reply is not slowed by
 * the old chat and never waits for this summary.
 */
async function runIdleCapsule(rt: AgentRuntime, session: SessionEntry): Promise<void> {
  if (rt.sessions.get(session.sessionId) !== session || session.activeTurn || session.idleCapsule) return;
  if (session.ctxState.items.length === 0 || rt.compiler.liveTokens(session.ctxState) < IDLE_CAPSULE_MIN_TOKENS) return;
  const run: IdleCapsuleRun = { cancelled: false, committing: false, done: Promise.resolve() };
  session.idleCapsule = run;
  const log = { agent: rt.agentId, session: session.sessionId };
  run.done = (async () => {
    try {
      const res = await runCompaction(rt, session, {
        trigger: "T4",
        force: true,
        coverAll: true,
        turnId: session.lastTurnId,
        shouldAbort: () => {
          if (run.cancelled || session.activeTurn) return true;
          run.committing = true;
          return false;
        },
      });
      const { status, reason, tokens_before, tokens_after } = res;
      console.error(JSON.stringify({ level: "info", msg: "idle session capsule", ...log, status, ...(reason ? { reason } : {}), tokens_before, tokens_after }));
    } catch (err) {
      console.error(JSON.stringify({ level: "warn", msg: "idle session capsule failed", ...log, detail: err instanceof Error ? err.message : String(err) }));
    } finally {
      if (session.idleCapsule === run) session.idleCapsule = undefined;
      // A dropped summary (the owner wrote meanwhile) can leave a later idle timer that found it still running and
      // gave up: start the idle clock again, so a quiet chat still gets its capsule.
      if (run.cancelled && !session.activeTurn && !session.idleTimer) armIdleCapsule(rt, session);
    }
  })();
  await run.done;
}

/** context.handover {level: day | week | session, until?}: a capsule over the agent's capsules (background/handover_job.ts). */
export async function handover(rt: AgentRuntime, params: Record<string, unknown>): Promise<{ capsule_id?: string; skipped?: string }> {
  const { level, until } = params;
  if (level !== "day" && level !== "week" && level !== "session") {
    throw new CoreError({ code: "E_BAD_REQUEST", message: `context.handover invalid level ${JSON.stringify(level)}` });
  }
  if (until !== undefined && (typeof until !== "string" || !Number.isFinite(Date.parse(until)))) {
    throw new CoreError({ code: "E_BAD_REQUEST", message: `context.handover invalid until ${JSON.stringify(until)}` });
  }
  return runHandoverJob(level, {
    capsules: await readAgentCapsules(rt),
    ...(until !== undefined ? { untilMs: Date.parse(until as string) } : {}),
    summarize: compactionSummarize(rt, null, null),
    append: async (events) => {
      await appendRows(rt, events, null, null);
    },
    model: rt.resolved.lanes.compaction.model,
  });
}
