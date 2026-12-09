// Memory and history tools over the agent bus (card T034 step 5; schema/v1/aux-api.json bus memory.recall,
// memory.remember, history.search, history.grep, history.expand; stories E02-S01, E08-S04). Toolsets `memory`
// and `history`. Results reach the model fenced as untrusted (untrusted.ts, applied by the loop at ingest).
import { obj, opt, str, num, arr, oneOf } from "@earendil-works/pi-schema";
import { ToolError, type ToolSpec } from "@trellis/tools";

/** The part of the bus peer the tools need. */
export interface BusCaller {
  request<R = unknown>(method: string, params: unknown): Promise<R>;
}

export interface BusToolDeps {
  bus: BusCaller;
  /** The current turn's user_msg ledger event id (source_event_ids for remember). */
  currentUserMsgId(sessionId: string): string | undefined;
  timeoutMs?: number;
}

export interface RecallHitWire {
  ref: string;
  text: string;
  provider?: string;
  score?: number;
  scope?: string;
  sensitivity?: string;
  valid_from?: string;
  valid_to?: string;
  source_event_ids?: string[];
  /** C6 (design 1 M3): item, capsule (a past episode) or event. */
  source?: string;
  /** C6: item importance 0..1. */
  importance?: number;
  /** C6: item confidence 0..1, only when the item has one. */
  confidence?: number;
}

/** C6: "sure" shown with a hit: confidence, or importance when confidence is not set. */
export function sureOf(h: { confidence?: number; importance?: number }): number | undefined {
  const v = typeof h.confidence === "number" ? h.confidence : h.importance;
  return typeof v === "number" && Number.isFinite(v) ? Number(v.toFixed(2)) : undefined;
}

function errCode(e: unknown): string {
  const any = e as { code?: unknown; data?: { code?: unknown } } | undefined;
  const c = typeof any?.code === "string" ? any.code : typeof any?.data?.code === "string" ? any.data.code : "";
  return /^E_[A-Z_]+$/.test(c) ? c : "E_UNAVAILABLE";
}

export async function busCall<R>(bus: BusCaller, method: string, params: unknown, timeoutMs = 10_000): Promise<R> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`${method} timed out after ${timeoutMs} ms`), { code: "E_TIMEOUT" })), timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([bus.request<R>(method, params), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function call<R>(d: BusToolDeps, method: string, params: Record<string, unknown>): Promise<R> {
  try {
    return await busCall<R>(d.bus, method, params, d.timeoutMs);
  } catch (e) {
    throw new ToolError(errCode(e), `${method} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

function clean(o: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined));
}

export function formatHits(hits: readonly RecallHitWire[]): string {
  if (hits.length === 0) return "(no memories matched)";
  return hits
    .map((h, i) => {
      const sure = sureOf(h);
      const meta = [h.provider, h.scope, h.valid_from ? `since ${h.valid_from}` : "", sure !== undefined ? `sure ${sure}` : ""]
        .filter(Boolean)
        .join(", ");
      return `[${i + 1}] ${h.ref}${meta ? ` (${meta})` : ""}: ${h.text}`;
    })
    .join("\n");
}

const base = { timeoutMs: 15_000, maxResultBytes: 24_000, available: () => true as const };

export function busTools(d: BusToolDeps): ToolSpec[] {
  const recall: ToolSpec<{ query: string; k?: number }> = {
    ...base,
    name: "recall",
    description: "Search your long-term memory for facts, decisions and preferences you stored earlier. Returns matching items with their ids.",
    schema: obj({ query: str({ description: "What to look for" }), k: opt(num({ description: "How many items (default 5)" })) }),
    toolset: "memory",
    parallelSafe: true,
    replay: "safe",
    async run(a, ctx) {
      const r = await call<{ hits?: RecallHitWire[] }>(d, "memory.recall", clean({ query: a.query, k: a.k, session_id: ctx.sessionId }));
      const hits = r.hits ?? [];
      return { text: formatHits(hits), details: { hits } };
    },
  };

  const remember: ToolSpec<{ text: string; scope?: string; sensitivity?: string; importance?: number; supersedes?: string }> = {
    ...base,
    name: "remember",
    description:
      "Store one durable fact, decision or preference in long-term memory so later sessions can recall it. Pass supersedes with an item id to replace an outdated item.",
    schema: obj({
      text: str({ description: "The fact to remember, self-contained" }),
      scope: opt(oneOf(["node", "project", "fleet"] as const, { description: "Default node" })),
      sensitivity: opt(oneOf(["public", "internal", "secret"] as const, { description: "Default internal" })),
      importance: opt(num({ description: "0..1" })),
      supersedes: opt(str({ description: "Item id this replaces" })),
    }),
    toolset: "memory",
    parallelSafe: false,
    replay: "unsafe",
    async run(a, ctx) {
      const src = d.currentUserMsgId(ctx.sessionId);
      if (!src) throw new ToolError("E_BAD_REQUEST", "remember needs a user message in this turn");
      const r = await call<{ item_id: string; event_id?: string; closed?: string }>(
        d,
        "memory.remember",
        clean({
          text: a.text,
          scope: a.scope,
          sensitivity: a.sensitivity,
          importance: a.importance,
          supersedes: a.supersedes,
          source_event_ids: [src],
          session_id: ctx.sessionId,
        }),
      );
      return { text: `remembered as ${r.item_id}${r.closed ? ` (closed ${r.closed})` : ""}`, details: r };
    },
  };

  const historySearch: ToolSpec<{ query: string; session_id?: string; limit?: number }> = {
    ...base,
    name: "history_search",
    description: "Full-text search over your past conversations and their summaries. Hits are grouped by session.",
    schema: obj({ query: str(), session_id: opt(str()), limit: opt(num()) }),
    toolset: "history",
    parallelSafe: true,
    replay: "safe",
    async run(a) {
      type G = { capsule_id?: string; session_id: string; origin?: string; hits: Array<{ event_id: string; seq: number; kind: string; ts: string; snippet: string }> };
      const r = await call<{ groups?: G[] }>(d, "history.search", clean({ query: a.query, session_id: a.session_id, limit: a.limit }));
      const groups = r.groups ?? [];
      const text = groups.length
        ? groups
            .map((g) => {
              const head = `session ${g.session_id}${g.capsule_id ? ` capsule ${g.capsule_id}` : ""}${g.origin ? ` (${g.origin})` : ""}`;
              return [head, ...g.hits.map((h) => `  #${h.seq} ${h.kind} ${h.ts} ${h.event_id}: ${h.snippet}`)].join("\n");
            })
            .join("\n")
        : "(no history matched)";
      return { text, details: { groups } };
    },
  };

  const historyGrep: ToolSpec<{ pattern: string; session_id?: string; kinds?: string[]; limit?: number }> = {
    ...base,
    name: "history_grep",
    description: "Regular-expression search over the raw events of your past conversations.",
    schema: obj({ pattern: str({ description: "Regular expression" }), session_id: opt(str()), kinds: opt(arr(str())), limit: opt(num()) }),
    toolset: "history",
    parallelSafe: true,
    replay: "safe",
    async run(a) {
      type M = { event_id: string; seq: number; session_id: string; kind: string; ts: string; line: string };
      const r = await call<{ matches?: M[] }>(d, "history.grep", clean({ pattern: a.pattern, session_id: a.session_id, kinds: a.kinds, limit: a.limit }));
      const matches = r.matches ?? [];
      const text = matches.length ? matches.map((m) => `#${m.seq} ${m.session_id} ${m.kind} ${m.ts} ${m.event_id}: ${m.line}`).join("\n") : "(no matches)";
      return { text, details: { matches } };
    },
  };

  const historyExpand: ToolSpec<{ capsule_id: string; limit?: number }> = {
    ...base,
    name: "history_expand",
    description: "Show the raw events a summary capsule covers, by capsule id.",
    schema: obj({ capsule_id: str(), limit: opt(num()) }),
    toolset: "history",
    parallelSafe: true,
    replay: "safe",
    async run(a) {
      type E = { event_id: string; seq: number; kind: string; ts?: string; payload?: unknown };
      const r = await call<{ events?: E[] }>(d, "history.expand", clean({ capsule_id: a.capsule_id, limit: a.limit }));
      const events = r.events ?? [];
      const text = events.length ? events.map((e) => `#${e.seq} ${e.kind} ${e.ts ?? ""} ${e.event_id}: ${JSON.stringify(e.payload ?? {})}`).join("\n") : "(capsule covers no events)";
      return { text, details: { events } };
    },
  };

  return [recall, remember, historySearch, historyGrep, historyExpand];
}
