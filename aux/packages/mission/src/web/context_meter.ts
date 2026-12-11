// Card t_b9f80752 (v0.10.4 D5): ONE context meter per node. The agent runtime reports {agent, session_id, mission_id?,
// used, budget, window, model} after every model call (bus event `context_usage`, relayed by aux-node api.ts); the
// meter keeps the latest report per mission, per session and per agent, plus the latest overall. The overlord routes
// (mission/web/routes.ts) and the minion page server (minionui/ui.ts) read it through GET /mission/api/context.

/** What the meter line shows: tokens in the live view, B, the real window, the model. */
export interface ContextUsage {
  used: number;
  budget: number;
  window: number;
  model: string;
}

/** One runtime report (the `context_usage` event: agent and session_id ride the event, the rest is its data). */
export interface ContextReport extends ContextUsage {
  agent?: string;
  session_id?: string;
  mission_id?: string;
}

/** Port behind GET /mission/api/context. */
export interface ContextMeterPort {
  usage(key: string): Promise<ContextUsage | null> | ContextUsage | null;
}

export interface ContextMeter extends ContextMeterPort {
  /** Keeps `usage` as the latest for this mission id (or session id, or agent name). */
  record(key: string, usage: ContextUsage): void;
  /** One runtime report: recorded under its mission, session and agent, and as the node's latest. */
  report(r: ContextReport): void;
  /** Feeds a `context_usage` or `compaction` bus event (api.ts dispatchBusEvent); anything else or malformed numbers are ignored. */
  feed(ev: { agent?: string; session_id?: string; type?: string; data?: Record<string, unknown> }): boolean;
  /** R205-E: exact latest usage for `sessionId` (no node-wide fallback, null when unknown). */
  sessionUsage(sessionId: string): ContextUsage | null;
  /** R205-E: compaction count observed on the bus for `sessionId`. */
  compactions(sessionId: string): number;
  /** R205-E: records one compaction for `sessionId`. */
  recordCompaction(sessionId: string): void;
  /** Before the first call: the node asks its runtime for the default model's budget and window (used 0). */
  setDefault(fn: (() => Promise<ContextUsage | null>) | null): void;
}

const num = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/**
 * In-memory meter. usage(key): the latest report for that mission / session / agent; else the node's latest report
 * (one meter per node: an Agent Chat session is not always a mission); else the default model's numbers with used 0.
 * Null only when no runtime has reported and none can be asked.
 */
export function createContextMeter(): ContextMeter {
  const latest = new Map<string, ContextUsage>();
  const compactionCounts = new Map<string, number>();
  let last: ContextUsage | null = null;
  let fallback: (() => Promise<ContextUsage | null>) | null = null;
  const meter: ContextMeter = {
    record(key, usage) {
      const u = { used: usage.used, budget: usage.budget, window: usage.window, model: usage.model };
      latest.set(key, u);
      last = u;
    },
    report(r) {
      const u: ContextUsage = { used: r.used, budget: r.budget, window: r.window, model: r.model };
      for (const k of [r.mission_id, r.session_id, r.agent ? `agent:${r.agent}` : undefined]) if (k) latest.set(k, u);
      last = u;
    },
    recordCompaction(sessionId) {
      if (!sessionId) return;
      compactionCounts.set(sessionId, (compactionCounts.get(sessionId) ?? 0) + 1);
    },
    compactions(sessionId) {
      return sessionId ? (compactionCounts.get(sessionId) ?? 0) : 0;
    },
    sessionUsage(sessionId) {
      const hit = sessionId ? latest.get(sessionId) : undefined;
      return hit ? { ...hit } : null;
    },
    feed(ev) {
      if (ev.type === "compaction") {
        if (typeof ev.session_id !== "string" || !ev.session_id) return false;
        meter.recordCompaction(ev.session_id);
        return true;
      }
      if (ev.type !== "context_usage" || !ev.data) return false;
      const d = ev.data;
      if (!num(d.used) || !num(d.budget) || !num(d.window) || typeof d.model !== "string") return false;
      meter.report({
        used: d.used,
        budget: d.budget,
        window: d.window,
        model: d.model,
        ...(ev.agent ? { agent: ev.agent } : {}),
        ...(ev.session_id ? { session_id: ev.session_id } : {}),
        ...(typeof d.mission_id === "string" && d.mission_id ? { mission_id: d.mission_id } : {}),
      });
      return true;
    },
    setDefault(fn) {
      fallback = fn;
    },
    async usage(key) {
      const hit = latest.get(key) ?? latest.get(`agent:${key}`);
      if (hit) return { ...hit };
      if (last) return { ...last };
      if (fallback) {
        try {
          const d = await fallback();
          if (d) return { ...d };
        } catch {
          /* the runtime could not answer: no numbers */
        }
      }
      return null;
    },
  };
  return meter;
}

let nodeMeter: ContextMeter | null = null;
/** The node's ONE meter (a node is one process: api.ts feeds it, the overlord routes and the minion page read it). */
export function nodeContextMeter(): ContextMeter {
  return (nodeMeter ??= createContextMeter());
}
