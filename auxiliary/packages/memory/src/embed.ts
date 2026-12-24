// Embedders, int8 quantisation, the sqlite-vec VectorIndex and embedding generations.
// Specification references:
// - docs/spec/01-prd.md E03-S02 (model id, dim and quantisation on every vector row; a model change starts a
//   background re-embed; queries use the newest complete generation; licence recorded)
// - docs/spec/05-design.md 3.4 (vec_chunks, embedding_generations), 6.1 (VectorIndex)
// - docs/spec/research/13-memory-context-selfmod.md 1.4 (int8 by default, pin and version)
// - docs/spikes/X2-sqlite.md (BigInt for vec0 integer columns)
//
// One vec0 table per generation (`vec_chunks_g<N>`): a new model may have another dimension, and the old
// generation must keep answering queries while the new one is built. Every row carries generation, model_id,
// dim and quantizer.

import type { GenerationInfo, VectorIndex } from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";
import { wordTokens } from "./text.ts";

export interface Embedder {
  /** Model id, pinned (for example "all-MiniLM-L6-v2@onnx-int8"). */
  id: string;
  dim: number;
  quantizer: "int8";
  /** Licence of the model, recorded on the generation (E03-S02). */
  licence?: string;
  embed(texts: string[]): Promise<Float32Array[]>;
  dispose?(): Promise<void>;
}

export type EmbedLogLevel = "info" | "warn" | "error";
export type EmbedLogFn = (level: EmbedLogLevel, msg: string, fields?: Record<string, unknown>) => void;

export interface EmbedGuardNotice {
  kind: "loop" | "cap" | "budget" | "denial_breaker" | "unavailable";
  detail: string;
}

export type EmbedGuardNoticeFn = (notice: EmbedGuardNotice) => void | Promise<void>;

export interface ReembedProgress {
  generation: number;
  model_id: string;
  dim: number;
  quantizer: string;
  embedded: number;
  total: number;
  last_rid: number;
  state: "building" | "complete";
}

/** Quantise an L2-normalised float vector to int8 (x * 127, rounded, clamped). */
export function quantizeInt8(v: Float32Array): Int8Array {
  const out = new Int8Array(v.length);
  for (let i = 0; i < v.length; i++) {
    const q = Math.round(v[i]! * 127);
    out[i] = q > 127 ? 127 : q < -127 ? -127 : q;
  }
  return out;
}

export function l2normalise(v: Float32Array): Float32Array {
  let s = 0;
  for (let i = 0; i < v.length; i++) s += v[i]! * v[i]!;
  if (s === 0) return v;
  const n = Math.sqrt(s);
  for (let i = 0; i < v.length; i++) v[i] = v[i]! / n;
  return v;
}

function fnv1a(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/**
 * Deterministic test embedder: feature hashing of words and character 3-grams of each word, L2-normalised.
 * Spelling variants and shared stems land close together, so it can stand in for a model in tests and until
 * The real one is vendored separately. Not a semantic model.
 */
export class HashEmbedder implements Embedder {
  readonly id: string;
  readonly dim: number;
  readonly quantizer = "int8" as const;
  readonly licence = "test-only: deterministic feature hashing, no model";

  constructor(opts: { dim?: number; id?: string } = {}) {
    this.dim = opts.dim ?? 384;
    this.id = opts.id ?? `hash-v1-${this.dim}`;
  }

  embedOne(text: string): Float32Array {
    const v = new Float32Array(this.dim);
    const add = (feature: string, w: number): void => {
      const h = fnv1a(feature);
      const sign = (h >>> 31) === 1 ? -1 : 1;
      v[h % this.dim]! += sign * w;
    };
    for (const word of wordTokens(text)) {
      add(`w:${word}`, 1);
      const padded = `^${word}$`;
      for (let i = 0; i + 3 <= padded.length; i++) add(`c:${padded.slice(i, i + 3)}`, 0.5);
    }
    return l2normalise(v);
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    return texts.map((t) => this.embedOne(t));
  }
}

interface GenRow {
  generation: number;
  model_id: string;
  dim: number;
  quantizer: string;
  state: "building" | "complete";
  licence: string;
  last_rid: number;
}

function toInfo(r: GenRow): GenerationInfo {
  return {
    generation: r.generation,
    modelId: r.model_id,
    dim: r.dim,
    quantizer: r.quantizer,
    state: r.state,
    licence: r.licence,
  };
}

export function vecTable(generation: number): string {
  if (!Number.isSafeInteger(generation) || generation < 1) throw new Error(`bad generation ${generation}`);
  return `vec_chunks_g${generation}`;
}

/** VectorIndex (design 6.1) over one generation's vec0 table. Ids are chunk ids; score is cosine similarity. */
export class SqliteVectorIndex implements VectorIndex {
  readonly #node: NodeDb;
  readonly #info: GenerationInfo;
  readonly #table: string;

  constructor(node: NodeDb, info: GenerationInfo) {
    this.#node = node;
    this.#info = info;
    this.#table = vecTable(info.generation);
  }

  async generation(): Promise<GenerationInfo> {
    return { ...this.#info };
  }

  upsertSync(rows: { id: string; vector: Int8Array | Float32Array }[]): void {
    const del = this.#node.stmt(`DELETE FROM ${this.#table} WHERE chunk_id = ?`);
    const ins = this.#node.stmt(
      `INSERT INTO ${this.#table}(chunk_id, embedding, generation, model_id, dim, quantizer) ` +
        "VALUES (?, vec_int8(?), ?, ?, ?, ?)",
    );
    for (const r of rows) {
      if (r.vector.length !== this.#info.dim) {
        throw new Error(`vector dim ${r.vector.length} != generation dim ${this.#info.dim}`);
      }
      const q = r.vector instanceof Int8Array ? r.vector : quantizeInt8(r.vector);
      del.run(r.id);
      ins.run(r.id, q, BigInt(this.#info.generation), this.#info.modelId, BigInt(this.#info.dim), this.#info.quantizer);
    }
  }

  async upsert(rows: { id: string; vector: Int8Array | Float32Array }[]): Promise<void> {
    this.#node.tx(() => this.upsertSync(rows));
  }

  async search(vector: Float32Array, k: number, filter?: { ids?: string[] }): Promise<{ id: string; score: number }[]> {
    const q = quantizeInt8(vector);
    if (q.every((x) => x === 0)) return [];
    const kk = Math.max(1, Math.min(4096, Math.floor(k)));
    const rows = this.#node
      .stmt(
        `SELECT chunk_id, distance FROM ${this.#table} WHERE embedding MATCH vec_int8(?) AND k = ? ` +
          "AND generation = ? ORDER BY distance",
      )
      .all(q, BigInt(kk), BigInt(this.#info.generation)) as { chunk_id: string; distance: number }[];
    const allow = filter?.ids === undefined ? null : new Set(filter.ids);
    return rows
      .filter((r) => allow === null || allow.has(r.chunk_id))
      .map((r) => ({ id: r.chunk_id, score: 1 - r.distance }));
  }

  deleteSync(ids: string[]): void {
    const del = this.#node.stmt(`DELETE FROM ${this.#table} WHERE chunk_id = ?`);
    for (const id of ids) del.run(id);
  }

  async delete(ids: string[]): Promise<void> {
    this.#node.tx(() => this.deleteSync(ids));
  }
}

export const REEMBED_BATCH = 64;

/**
 * Embedding generations. setEmbedder() creates a generation (state building) and a background re-embed loop
 * that walks chunks in rid order in batches, yields to the event loop between batches and resumes from
 * last_rid after a restart. Queries use the newest complete generation whose embedder is registered.
 */
export class EmbeddingManager {
  readonly #node: NodeDb;
  readonly #embedders = new Map<number, Embedder>();
  readonly #loops = new Map<number, Promise<void>>();
  readonly #locks = new Map<number, Promise<unknown>>();
  /** Bumped by reset(): a batch embedding across a rebuild throws its result away. */
  #epoch = 0;
  #stopped = false;
  #log: EmbedLogFn = () => {};
  #onGuardNotice: EmbedGuardNoticeFn = () => {};
  #guardEmitted = new Set<number>();
  batchSize = REEMBED_BATCH;
  /** Last background re-embed failure (the loop stops; the generation stays building and resumable). */
  lastError: { generation: number; message: string } | null = null;

  constructor(node: NodeDb, hooks?: { log?: EmbedLogFn; onGuardNotice?: EmbedGuardNoticeFn }) {
    this.#node = node;
    if (hooks?.log) this.#log = hooks.log;
    if (hooks?.onGuardNotice) this.#onGuardNotice = hooks.onGuardNotice;
  }

  /** Configure structured progress logging and guard_notice callback for background re-embed. */
  setHooks(hooks: { log?: EmbedLogFn; onGuardNotice?: EmbedGuardNoticeFn }): void {
    if (hooks.log) this.#log = hooks.log;
    if (hooks.onGuardNotice) this.#onGuardNotice = hooks.onGuardNotice;
  }

  get enabled(): boolean {
    return this.#node.vectors.enabled;
  }

  init(): void {
    // Nothing to start until an embedder is registered: loops need the model to embed.
  }

  #rows(): GenRow[] {
    return this.#node
      .stmt(
        "SELECT generation, model_id, dim, quantizer, state, licence, last_rid FROM embedding_generations " +
          "ORDER BY generation",
      )
      .all() as unknown as GenRow[];
  }

  #row(generation: number): GenRow | undefined {
    return this.#node
      .stmt(
        "SELECT generation, model_id, dim, quantizer, state, licence, last_rid FROM embedding_generations " +
          "WHERE generation = ?",
      )
      .get(generation) as GenRow | undefined;
  }

  listGenerations(): GenerationInfo[] {
    return this.#rows().map(toInfo);
  }

  countVectors(generation: number): number {
    if (!this.enabled) return 0;
    try {
      return (this.#node.stmt(`SELECT COUNT(*) AS n FROM ${vecTable(generation)}`).get() as { n: number }).n;
    } catch {
      return 0;
    }
  }

  index(generation: number): SqliteVectorIndex | null {
    const r = this.#row(generation);
    return r === undefined || !this.enabled ? null : new SqliteVectorIndex(this.#node, toInfo(r));
  }

  /** Serialise vector writes per generation (its background loop and catch-up share one cursor). */
  #lock<T>(generation: number, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.#locks.get(generation) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.catch(() => undefined);
    this.#locks.set(generation, settled);
    void settled.then(() => {
      if (this.#locks.get(generation) === settled) this.#locks.delete(generation);
    });
    return next;
  }

  #createTable(r: GenRow): void {
    this.#node.db.exec(
      `CREATE VIRTUAL TABLE IF NOT EXISTS ${vecTable(r.generation)} USING vec0(` +
        `chunk_id text primary key, embedding int8[${r.dim}] distance_metric=cosine, generation integer, ` +
        "+model_id text, +dim integer, +quantizer text)",
    );
  }

  /**
   * Register an embedder. Reuses the generation with the same model id, dim and quantizer (resuming its
   * re-embed if still building); otherwise creates a new building generation. Returns null with vectors off.
   */
  setEmbedder(e: Embedder): GenerationInfo | null {
    if (!this.enabled) return null;
    if (!Number.isSafeInteger(e.dim) || e.dim < 1 || e.dim > 8192) throw new Error(`bad embedder dim ${e.dim}`);
    let row = this.#rows()
      .reverse()
      .find((r) => r.model_id === e.id && r.dim === e.dim && r.quantizer === e.quantizer);
    if (row === undefined) {
      row = this.#node.tx(() => {
        const res = this.#node
          .stmt(
            "INSERT INTO embedding_generations(model_id, dim, quantizer, state, licence, created_at) " +
              "VALUES (?, ?, ?, 'building', ?, ?)",
          )
          .run(e.id, e.dim, e.quantizer, e.licence ?? "", new Date().toISOString());
        const r = this.#row(Number(res.lastInsertRowid))!;
        this.#createTable(r);
        return r;
      });
    } else {
      this.#createTable(row);
    }
    this.#embedders.set(row.generation, e);
    this.#guardEmitted.delete(row.generation);
    if (row.state === "building") {
      const total = this.#chunkCount();
      this.#log("info", "re-embed generation started", {
        generation: row.generation,
        model_id: row.model_id,
        dim: row.dim,
        quantizer: row.quantizer,
        licence: row.licence,
        last_rid: row.last_rid,
        total_chunks: total,
      });
      this.#startLoop(row.generation);
    }
    return toInfo(row);
  }

  /** Attach an embedder to an already-complete matching generation (e.g. across restart during migration). */
  attachCompleteEmbedder(e: Embedder): GenerationInfo | null {
    if (!this.enabled) return null;
    const row = this.#rows()
      .reverse()
      .find((r) => r.state === "complete" && r.model_id === e.id && r.dim === e.dim && r.quantizer === e.quantizer);
    if (row === undefined) return null;
    this.#createTable(row);
    this.#embedders.set(row.generation, e);
    return toInfo(row);
  }

  #chunkCount(): number {
    try {
      return Number((this.#node.stmt("SELECT COUNT(*) AS n FROM chunks").get() as { n: number | bigint }).n);
    } catch {
      return 0;
    }
  }

  async #emitGuard(generation: number, detail: string): Promise<void> {
    if (this.#guardEmitted.has(generation)) return;
    this.#guardEmitted.add(generation);
    try {
      await this.#onGuardNotice({ kind: "unavailable", detail });
    } catch {
      // Never let a guard_notice sink crash the embed manager.
    }
  }

  /** Newest complete generation whose embedder is registered in this process, or null (keyword-only). */
  queryGeneration(): GenerationInfo | null {
    if (!this.enabled) return null;
    const rows = this.#rows().filter((r) => r.state === "complete" && this.#embedders.has(r.generation));
    const r = rows[rows.length - 1];
    return r === undefined ? null : toInfo(r);
  }

  /** Vector search on the query generation; null when there is none. */
  async search(text: string, k: number): Promise<{ generation: number; hits: { id: string; score: number }[] } | null> {
    const g = this.queryGeneration();
    if (g === null) return null;
    const e = this.#embedders.get(g.generation)!;
    const [v] = await e.embed([text]);
    if (v === undefined) return null;
    const idx = this.index(g.generation);
    if (idx === null) return null;
    return { generation: g.generation, hits: await idx.search(v, k) };
  }

  /** Embed one batch of chunks past last_rid for a generation; returns how many were read (0 = caught up). */
  async #batch(generation: number, markComplete: boolean): Promise<number> {
    return this.#lock(generation, async () => {
      if (this.#stopped || this.#node.closed) return 0;
      const epoch = this.#epoch;
      const r = this.#row(generation);
      const e = this.#embedders.get(generation);
      if (r === undefined || e === undefined) return 0;
      const rows = this.#node
        .stmt("SELECT rid, chunk_id, text FROM chunks WHERE rid > ? ORDER BY rid LIMIT ?")
        .all(r.last_rid, BigInt(this.batchSize)) as { rid: number; chunk_id: string; text: string }[];
      if (rows.length === 0) {
        if (markComplete && r.state === "building") {
          this.#node.tx(() => {
            this.#node
              .stmt("UPDATE embedding_generations SET state = 'complete', completed_at = ? WHERE generation = ?")
              .run(new Date().toISOString(), generation);
            this.#pruneOlder();
          });
        }
        return 0;
      }
      const vecs = await e.embed(rows.map((x) => x.text));
      if (this.#stopped || this.#node.closed) return 0;
      if (epoch !== this.#epoch) return 1; // rebuilt meanwhile: discard, read again from the reset cursor
      this.#node.tx(() => {
        const cur = this.#row(generation);
        if (cur === undefined) return; // pruned while embedding
        const idx = new SqliteVectorIndex(this.#node, toInfo(cur));
        const still = this.#node.stmt("SELECT 1 AS ok FROM chunks WHERE rid = ? AND chunk_id = ?");
        const keep: { id: string; vector: Float32Array }[] = [];
        rows.forEach((x, i) => {
          if (still.get(x.rid, x.chunk_id) !== undefined && vecs[i] !== undefined) {
            keep.push({ id: x.chunk_id, vector: vecs[i]! });
          }
        });
        idx.upsertSync(keep);
        this.#node
          .stmt("UPDATE embedding_generations SET last_rid = ? WHERE generation = ?")
          .run(rows[rows.length - 1]!.rid, generation);
      });
      return rows.length;
    });
  }

  /** Drop generations older than the newest complete one (they can never be queried again). */
  #pruneOlder(): void {
    const rows = this.#rows();
    const newest = rows.filter((r) => r.state === "complete").at(-1);
    if (newest === undefined) return;
    for (const r of rows) {
      if (r.generation >= newest.generation) continue;
      const oldEmb = this.#embedders.get(r.generation);
      this.#node.db.exec(`DROP TABLE IF EXISTS ${vecTable(r.generation)}`);
      this.#node.stmt("DELETE FROM embedding_generations WHERE generation = ?").run(r.generation);
      this.#embedders.delete(r.generation);
      this.#guardEmitted.delete(r.generation);
      if (oldEmb && !this.#hasEmbedderInstance(oldEmb)) {
        void oldEmb.dispose?.().catch(() => undefined);
      }
    }
    this.#node.resetStatements();
  }

  #hasEmbedderInstance(emb: Embedder): boolean {
    for (const v of this.#embedders.values()) if (v === emb) return true;
    return false;
  }

  #startLoop(generation: number): void {
    if (this.#loops.has(generation)) return;
    const run = async (): Promise<void> => {
      try {
        while (!this.#stopped && !this.#node.closed) {
          const n = await this.#batch(generation, true);
          const cur = this.#row(generation);
          if (cur !== undefined) {
            if (n > 0) {
              this.#log("info", "re-embed progress", {
                generation,
                model_id: cur.model_id,
                dim: cur.dim,
                quantizer: cur.quantizer,
                embedded: this.countVectors(generation),
                total_chunks: this.#chunkCount(),
                last_rid: cur.last_rid,
              });
            } else if (cur.state === "complete") {
              this.#log("info", "re-embed complete", {
                generation,
                model_id: cur.model_id,
                dim: cur.dim,
                quantizer: cur.quantizer,
                embedded: this.countVectors(generation),
                total_chunks: this.#chunkCount(),
              });
            }
          }
          if (n === 0) break;
          await new Promise<void>((res) => setImmediate(res));
        }
      } catch (err) {
        // The generation stays building with its cursor; setEmbedder() again (or a restart) resumes it.
        const message = (err as Error)?.message ?? String(err);
        this.lastError = { generation, message };
        const row = this.#row(generation);
        this.#log("error", "re-embed failed", {
          generation,
          model_id: row?.model_id ?? "unknown",
          error: message,
        });
        await this.#emitGuard(
          generation,
          `background re-embed failed for generation ${generation} (${row?.model_id ?? "unknown"}): ${message}`,
        );
      } finally {
        this.#loops.delete(generation);
      }
    };
    this.#loops.set(generation, run());
  }

  /** Embed new chunks into every complete generation (called by the projector and remember after indexing). */
  async catchUp(): Promise<void> {
    if (!this.enabled) return;
    for (const r of this.#rows()) {
      if (r.state !== "complete" || !this.#embedders.has(r.generation)) continue;
      try {
        while ((await this.#batch(r.generation, false)) > 0) {
          // keep going until caught up
        }
      } catch (err) {
        // Never fail the caller (the item is already committed and keyword-searchable); retried next time.
        const message = (err as Error)?.message ?? String(err);
        this.lastError = { generation: r.generation, message };
        this.#log("warn", "embedding catch-up failed", {
          generation: r.generation,
          model_id: r.model_id,
          error: message,
        });
        await this.#emitGuard(
          r.generation,
          `embedding catch-up failed for generation ${r.generation} (${r.model_id}): ${message}`,
        );
      }
    }
  }

  /** Resolve when no background re-embed loop is running. */
  async whenIdle(): Promise<void> {
    while (this.#loops.size > 0) await Promise.all([...this.#loops.values()]);
  }

  /** Delete the vectors of chunks (inside the caller's transaction). */
  deleteChunksSync(chunkIds: string[]): void {
    if (!this.enabled || chunkIds.length === 0) return;
    for (const r of this.#rows()) new SqliteVectorIndex(this.#node, toInfo(r)).deleteSync(chunkIds);
  }

  /** Rebuild: run fn (drop and recreate derived tables), empty every generation's vectors, rewind cursors. */
  async reset(fn: () => void): Promise<void> {
    this.#node.tx(() => {
      fn();
      if (this.enabled) {
        for (const r of this.#rows()) {
          this.#node.db.exec(`DROP TABLE IF EXISTS ${vecTable(r.generation)}`);
          this.#createTable(r);
        }
      }
      this.#node.stmt("UPDATE embedding_generations SET last_rid = 0").run();
    });
    this.#epoch++;
    this.#node.resetStatements();
    for (const r of this.#rows()) if (r.state === "building" && this.#embedders.has(r.generation)) this.#startLoop(r.generation);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    await this.whenIdle();
    await Promise.all([...this.#locks.values()]);
    const disposed = new Set<Embedder>();
    for (const emb of this.#embedders.values()) {
      if (disposed.has(emb)) continue;
      disposed.add(emb);
      await emb.dispose?.().catch(() => undefined);
    }
  }
}
