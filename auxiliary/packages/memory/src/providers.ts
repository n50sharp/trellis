// Memory providers: the built-in store is one provider; several can be active at once.
// Specification references:
// - docs/spec/05-design.md 6.1 MemoryProvider (retain, recall, reflect?, forget, export)
// - docs/spec/01-prd.md E02-S09 (built-in store is itself a provider; two providers active, recall merges
//   results with provenance)
// - docs/spec/research/13-memory-context-selfmod.md 1.2 (thin native layer + provider adapters)
// - schema/v1/aux-api.json bus memory.recall (merged over every active provider by reciprocal rank)
//
// Field names are snake_case like the aux.v1 contract; the camelCase draft types in @trellis/aux-sdk predate it.

import { CoreError } from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";
import { cutToTokens, recall, RECALL_WEIGHTS, type RecallHit, type RecallQuery, type Scope, type Sensitivity } from "./recall.ts";
import { closeItem, remember, type AppendFn, type ScanFn } from "./remember.ts";
import type { OriginFn } from "./projection.ts";
import { normAgent, normaliseText } from "./text.ts";

export interface MemCtx {
  agent_id: string;
  session_id?: string;
}

export interface MemoryInput {
  text: string;
  scope?: Scope;
  project?: string;
  sensitivity?: Sensitivity;
  importance?: number;
  confidence?: number;
  supersedes?: string;
  source_event_ids: string[];
  valid_from?: string;
  valid_to?: string;
}

export interface MemoryItemRef {
  item_id: string;
  provider?: string;
  event_id?: string;
  closed?: string;
}

export interface MemoryItem {
  item_id: string;
  agent_id: string | null;
  scope: Scope;
  project?: string;
  sensitivity: Sensitivity;
  text: string;
  importance: number;
  confidence?: number;
  valid_from: string;
  valid_to?: string;
  supersedes?: string;
  source_event_ids: string[];
  provider: string;
}

export interface EventRange {
  from_seq: number;
  to_seq: number;
}

export interface ExportFilter {
  scopes?: Scope[];
  since?: string;
  until?: string;
  include_closed?: boolean;
}

/** Recall query as a provider sees it: the agent comes from ctx. */
export type ProviderRecallQuery = Omit<RecallQuery, "agent_id">;

export interface MemoryProvider {
  id: string;
  retain(items: MemoryInput[], ctx: MemCtx): Promise<MemoryItemRef[]>;
  /** Hits carry provenance (ref, source, provider, scope, sensitivity, validity, source_event_ids). */
  recall(q: ProviderRecallQuery, ctx: MemCtx): Promise<RecallHit[]>;
  reflect?(window: EventRange, ctx: MemCtx): Promise<MemoryInput[]>;
  forget(ref: MemoryItemRef, reason: string, ctx: MemCtx): Promise<void>;
  export(filter: ExportFilter, ctx: MemCtx): AsyncIterable<MemoryItem>;
}

export interface BuiltinProviderOptions {
  db: NodeDb;
  append: AppendFn;
  scan?: ScanFn;
  originOf?: OriginFn;
  now?: () => number;
}

interface ItemRow {
  item_id: string;
  agent_id: string | null;
  scope: Scope;
  project: string | null;
  sensitivity: Sensitivity;
  text: string;
  importance: number;
  confidence: number | null;
  valid_from: string;
  valid_to: string | null;
  supersedes: string | null;
  source_event_ids: string;
}

/** The node.db store as a provider (id "builtin"): retain = remember, forget = close with a reason. */
export class BuiltinProvider implements MemoryProvider {
  readonly id = "builtin";
  readonly db: NodeDb;
  readonly #opts: BuiltinProviderOptions;

  constructor(opts: BuiltinProviderOptions) {
    this.db = opts.db;
    this.#opts = opts;
  }

  #deps() {
    const d: { append: AppendFn; scan?: ScanFn; originOf?: OriginFn; now?: () => number } = { append: this.#opts.append };
    if (this.#opts.scan !== undefined) d.scan = this.#opts.scan;
    if (this.#opts.originOf !== undefined) d.originOf = this.#opts.originOf;
    if (this.#opts.now !== undefined) d.now = this.#opts.now;
    return d;
  }

  async retain(items: MemoryInput[], ctx: MemCtx): Promise<MemoryItemRef[]> {
    const out: MemoryItemRef[] = [];
    for (const it of items) {
      const input = { ...it, agent_id: ctx.agent_id } as Parameters<typeof remember>[1];
      if (ctx.session_id !== undefined) input.session_id = ctx.session_id;
      const r = await remember(this.db, input, this.#deps());
      const ref: MemoryItemRef = { item_id: r.item_id, provider: this.id, event_id: r.event_id };
      if (r.closed !== undefined) ref.closed = r.closed;
      out.push(ref);
    }
    return out;
  }

  async recall(q: ProviderRecallQuery, ctx: MemCtx): Promise<RecallHit[]> {
    const rq: RecallQuery = { ...q, agent_id: ctx.agent_id };
    if (rq.now === undefined && this.#opts.now !== undefined) rq.now = this.#opts.now();
    return recall(this.db, rq);
  }

  async forget(ref: MemoryItemRef, reason: string, ctx: MemCtx): Promise<void> {
    await closeItem(this.db, ref.item_id, reason, ctx, this.#deps());
  }

  async *export(filter: ExportFilter, ctx: MemCtx): AsyncIterable<MemoryItem> {
    const agent = normAgent(ctx.agent_id);
    const parts = ["agent_id = ?"];
    const params: string[] = [agent ?? ""];
    if (filter.scopes !== undefined && filter.scopes.length > 0) {
      parts.push(`scope IN (${filter.scopes.map(() => "?").join(", ")})`);
      params.push(...filter.scopes);
    }
    if (filter.since !== undefined) {
      parts.push("valid_from >= ?");
      params.push(filter.since);
    }
    if (filter.until !== undefined) {
      parts.push("valid_from <= ?");
      params.push(filter.until);
    }
    if (filter.include_closed !== true) parts.push("valid_to IS NULL");
    const rows = this.db
      .stmt(`SELECT * FROM memory_items WHERE ${parts.join(" AND ")} ORDER BY valid_from ASC, item_id ASC`)
      .all(...params) as unknown as ItemRow[];
    for (const r of rows) {
      const item: MemoryItem = {
        item_id: r.item_id,
        agent_id: r.agent_id,
        scope: r.scope,
        sensitivity: r.sensitivity,
        text: r.text,
        importance: r.importance,
        valid_from: r.valid_from,
        source_event_ids: JSON.parse(r.source_event_ids) as string[],
        provider: this.id,
      };
      if (r.project !== null) item.project = r.project;
      if (r.confidence !== null) item.confidence = r.confidence;
      if (r.valid_to !== null) item.valid_to = r.valid_to;
      if (r.supersedes !== null) item.supersedes = r.supersedes;
      yield item;
    }
  }
}

export interface MergedHit extends RecallHit {
  /** The provider's own score before the merge (score is the fused RRF score). */
  provider_score: number;
}

export interface RegistryOptions {
  /** Called when one provider's recall fails; the others still answer. */
  onError?: (providerId: string, err: unknown) => void;
}

/** Several active providers: recall fans out and merges by RRF over provider ranks with provenance kept. */
export class ProviderRegistry {
  readonly #providers: MemoryProvider[] = [];
  #primary: string | null = null;
  readonly #opts: RegistryOptions;

  constructor(opts: RegistryOptions = {}) {
    this.#opts = opts;
  }

  register(p: MemoryProvider, opts: { primary?: boolean } = {}): void {
    if (this.#providers.some((x) => x.id === p.id)) throw new Error(`memory provider ${p.id} already registered`);
    this.#providers.push(p);
    if (opts.primary === true || this.#primary === null) this.#primary = p.id;
  }

  unregister(id: string): void {
    const i = this.#providers.findIndex((p) => p.id === id);
    if (i >= 0) this.#providers.splice(i, 1);
    if (this.#primary === id) this.#primary = this.#providers[0]?.id ?? null;
  }

  list(): string[] {
    return this.#providers.map((p) => p.id);
  }

  get(id: string): MemoryProvider | undefined {
    return this.#providers.find((p) => p.id === id);
  }

  #primaryProvider(id?: string): MemoryProvider {
    const p = this.get(id ?? this.#primary ?? "");
    if (p === undefined) throw new CoreError({ code: "E_UNAVAILABLE", message: "no memory provider registered" });
    return p;
  }

  retain(items: MemoryInput[], ctx: MemCtx, providerId?: string): Promise<MemoryItemRef[]> {
    return this.#primaryProvider(providerId).retain(items, ctx);
  }

  forget(ref: MemoryItemRef, reason: string, ctx: MemCtx): Promise<void> {
    return this.#primaryProvider(ref.provider).forget(ref, reason, ctx);
  }

  async *export(filter: ExportFilter, ctx: MemCtx): AsyncIterable<MemoryItem> {
    for (const p of [...this.#providers]) yield* p.export(filter, ctx);
  }

  /** Fan out, fuse by RRF over each provider's rank, keep `provider`, drop duplicates by normalised text. */
  async recall(q: ProviderRecallQuery, ctx: MemCtx): Promise<MergedHit[]> {
    const k = Math.max(1, Math.min(200, Math.floor(q.k ?? 5)));
    const providers = [...this.#providers];
    // Each provider answers without the token cut; the cut applies once to the merged list.
    const { max_tokens: maxTokens, ...rest } = q;
    const settled = await Promise.allSettled(providers.map((p) => p.recall({ ...rest, k }, ctx)));
    const merged = new Map<string, { hit: MergedHit; fused: number; order: number }>();
    settled.forEach((res, pi) => {
      const p = providers[pi]!;
      if (res.status === "rejected") {
        this.#opts.onError?.(p.id, res.reason);
        return;
      }
      res.value.forEach((h, rank) => {
        const key = normaliseText(h.text);
        const add = 1 / (RECALL_WEIGHTS.rrf_k + rank + 1);
        const cur = merged.get(key);
        if (cur === undefined) {
          merged.set(key, {
            hit: { ...h, provider: h.provider || p.id, provider_score: h.score },
            fused: add,
            order: pi * 1000 + rank,
          });
        } else {
          cur.fused += add;
        }
      });
    });
    const out = [...merged.values()]
      .sort((a, b) => b.fused - a.fused || a.order - b.order)
      .map((m) => ({ ...m.hit, score: m.fused }));
    return cutToTokens(out.slice(0, k), maxTokens);
  }
}
