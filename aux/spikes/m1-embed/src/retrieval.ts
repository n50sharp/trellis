// Spike M1 retrieval: FTS5 BM25 (porter unicode61) and sqlite-vec vec0 KNN (float and int8) in node:sqlite,
// plus hybrid RRF k = 60, scored as recall@5 and recall@10.
// Spec: docs/spec/research/13-memory-context-selfmod.md section 1.4 (hybrid recall pipeline);
// docs/spikes/X2-sqlite.md (extension loading, BigInt for vec0 integers, single-quoted SQL literals).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import * as sqliteVec from "sqlite-vec";
import type { Corpus } from "./corpus.ts";
import { calibrateInt8Scale, looksLikeIdentifier, mean, quantizeInt8, recallAt, rrf, truncateRenorm } from "./vecmath.ts";

export const CANDIDATES = 50;

export interface RecallScores {
  r5: number;
  r10: number;
  /** recall@10 on the 45 paraphrase queries only */
  r10Paraphrase: number;
  /** recall@10 on the 15 exact-identifier queries only */
  r10Exact: number;
}

export interface VectorVariant {
  name: string;
  dim: number;
  type: "float" | "int8";
}

export class RetrievalDb {
  readonly dir: string;
  readonly db: DatabaseSync;

  constructor() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "m1-embed-"));
    this.db = new DatabaseSync(path.join(this.dir, "m1.db"), { allowExtension: true });
    sqliteVec.load(this.db);
    this.db.enableLoadExtension(false);
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    this.db.exec("CREATE VIRTUAL TABLE fts_items USING fts5(item_id UNINDEXED, text, tokenize = 'porter unicode61')");
  }

  close(): void {
    this.db.close();
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  indexText(corpus: Corpus): void {
    const ins = this.db.prepare("INSERT INTO fts_items (item_id, text) VALUES (?, ?)");
    this.db.exec("BEGIN");
    for (const it of corpus.items) ins.run(it.id, it.text);
    this.db.exec("COMMIT");
  }

  bm25(query: string, limit = CANDIDATES): string[] {
    const match = ftsQuery(query);
    if (!match) return [];
    const rows = this.db
      .prepare("SELECT item_id FROM fts_items WHERE fts_items MATCH ? ORDER BY bm25(fts_items) ASC LIMIT ?")
      .all(match, BigInt(limit)) as Array<{ item_id: string }>;
    return rows.map((r) => r.item_id);
  }

  /** Creates a vec0 table for one variant and returns a KNN search function over it. */
  indexVectors(
    table: string,
    variant: VectorVariant,
    ids: string[],
    docVectors: Float32Array[],
  ): (queryVector: Float32Array, limit?: number) => string[] {
    const docs = docVectors.map((v) => (variant.dim < v.length ? truncateRenorm(v, variant.dim) : v));
    const scale = variant.type === "int8" ? calibrateInt8Scale(docs) : 1;
    const col = variant.type === "int8" ? `int8[${variant.dim}]` : `float[${variant.dim}]`;
    this.db.exec(`CREATE VIRTUAL TABLE ${table} USING vec0(item_id TEXT PRIMARY KEY, embedding ${col} distance_metric=cosine)`);
    const wrap = variant.type === "int8" ? "vec_int8(?)" : "?";
    const ins = this.db.prepare(`INSERT INTO ${table} (item_id, embedding) VALUES (?, ${wrap})`);
    this.db.exec("BEGIN");
    docs.forEach((v, i) => ins.run(ids[i], variant.type === "int8" ? quantizeInt8(v, scale) : v));
    this.db.exec("COMMIT");
    const knn = this.db.prepare(`SELECT item_id FROM ${table} WHERE embedding MATCH ${wrap} AND k = ? ORDER BY distance`);
    return (q, limit = CANDIDATES) => {
      const qv = variant.dim < q.length ? truncateRenorm(q, variant.dim) : q;
      const bound = variant.type === "int8" ? quantizeInt8(qv, scale) : qv;
      return (knn.all(bound, BigInt(limit)) as Array<{ item_id: string }>).map((r) => r.item_id);
    };
  }
}

// Function words dropped from keyword queries: with OR semantics they would match almost every item and push
// noise into the RRF candidate list.
const STOPWORDS = new Set(
  ("a an and are at be because by can did do does for from had has have how i in is it its me my of on or our " +
    "should so that the their there this to was we were what when where which who why will with you your " +
    "any into than then them they up out about after before not no yes").split(" "),
);

/** Turns free text into an FTS5 OR query of quoted tokens, so punctuation in identifiers cannot break the syntax. */
export function ftsQuery(text: string): string {
  const tokens = text
    .split(/[^\p{L}\p{N}_]+/u)
    .filter((t) => t.length > 0 && !STOPWORDS.has(t.toLowerCase()));
  return [...new Set(tokens)].map((t) => `"${t.replaceAll('"', '""')}"`).join(" OR ");
}

export function score(corpus: Corpus, rankedByQuery: string[][]): RecallScores {
  const r = (k: number, filter: (exact: boolean) => boolean) =>
    mean(corpus.queries.flatMap((q, i) => (filter(q.exact) ? [recallAt(rankedByQuery[i], q.relevant, k)] : [])));
  return {
    r5: r(5, () => true),
    r10: r(10, () => true),
    r10Paraphrase: r(10, (e) => !e),
    r10Exact: r(10, (e) => e),
  };
}

export interface EvalResult {
  bm25: RecallScores;
  vector: Record<string, RecallScores>;
  /** equal-weight RRF k = 60 of BM25 and the vector list, per vector variant */
  hybrid: Record<string, RecallScores>;
  /** other fusions (see FUSIONS), per vector variant then per fusion name */
  fusion?: Record<string, Record<string, RecallScores>>;
}

/** Fusions compared with equal-weight RRF. Weights are [bm25, vector]. */
export const FUSIONS: Record<string, (query: string, bm25: string[], vec: string[]) => string[]> = {
  "rrf-1:1": (_q, b, v) => rrf([b, v]).map((f) => f.id),
  "rrf-1:2": (_q, b, v) => rrf([b, v], undefined, [1, 2]).map((f) => f.id),
  "rrf-1:4": (_q, b, v) => rrf([b, v], undefined, [1, 4]).map((f) => f.id),
  "gated": (q, b, v) => (looksLikeIdentifier(q) ? rrf([b, v]).map((f) => f.id) : v),
  "gated-1:2": (q, b, v) => (looksLikeIdentifier(q) ? rrf([b, v], undefined, [1, 2]).map((f) => f.id) : v),
};

/** Scores BM25 only, each vector variant alone, and each vector variant fused with BM25 by RRF k = 60. */
export function evaluate(
  corpus: Corpus,
  docVectors: Float32Array[],
  queryVectors: Float32Array[],
  variants: VectorVariant[],
): EvalResult {
  const rdb = new RetrievalDb();
  try {
    rdb.indexText(corpus);
    const ids = corpus.items.map((it) => it.id);
    const bm25Lists = corpus.queries.map((q) => rdb.bm25(q.text));
    const out: EvalResult = { bm25: score(corpus, bm25Lists), vector: {}, hybrid: {}, fusion: {} };
    variants.forEach((variant, vi) => {
      const search = rdb.indexVectors(`vec_${vi}`, variant, ids, docVectors);
      const vecLists = queryVectors.map((qv) => search(qv));
      out.vector[variant.name] = score(corpus, vecLists);
      const fused = vecLists.map((vl, qi) => rrf([bm25Lists[qi], vl]).map((f) => f.id));
      out.hybrid[variant.name] = score(corpus, fused);
      out.fusion![variant.name] = Object.fromEntries(Object.entries(FUSIONS).map(([name, fuse]) =>
        [name, score(corpus, vecLists.map((vl, qi) => fuse(corpus.queries[qi].text, bm25Lists[qi], vl)))]));
    });
    return out;
  } finally {
    rdb.close();
  }
}
