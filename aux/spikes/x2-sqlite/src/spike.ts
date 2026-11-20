// Spike X2 implementation: node:sqlite FTS5 + sqlite-vec + RRF hybrid recall over 1,000 synthetic rows.
// Spec citations:
// - docs/spec/03-architecture.md section 5.2 (A5 Memory service), section 7.1-7.2 (node.db), section 12 (ADR-004), section 14 (Spike X2)
// - docs/spec/05-design.md section 3.4 (node.db schema: chunks, fts_chunks, vec_chunks), section 6.1 (VectorIndex)
// - docs/spec/01-prd.md E03-S01 (hybrid keyword + vector search)

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import * as sqliteVec from "sqlite-vec";

export const VECTOR_DIM = 384;
export const DEFAULT_RRF_K = 60;

export interface FtsHit {
  chunkId: string;
  text: string;
  bm25Score: number;
}

export interface FtsDemoResult {
  sqliteVersion: string;
  hits: FtsHit[];
  trigramHits: FtsHit[];
}

export interface VectorHit {
  chunkId: string;
  distance: number;
}

export interface VectorDemoResult {
  sqliteVersion: string;
  vecVersion: string;
  loadablePath: string;
  hits: VectorHit[];
}

export interface RrfHit {
  chunkId: string;
  rrfScore: number;
  ftsRank: number | null;
  vecRank: number | null;
  bm25Score: number | null;
  vecDistance: number | null;
  text?: string;
}

export interface HybridBenchmarkTimings {
  initAndLoadExt: number;
  ingest1000Rows: number;
  fts5Query: number;
  vecKnnQuery: number;
  rrfFusion: number;
  hybridTotal: number;
  sqlHybridCteQuery: number;
}

export interface HybridBenchmarkReport {
  nodeVersion: string;
  sqliteVersion: string;
  vecVersion: string;
  platform: string;
  arch: string;
  rowCount: number;
  vectorDim: number;
  rrfK: number;
  timingsMs: HybridBenchmarkTimings;
  topHits: RrfHit[];
  sqlCteTopHits: RrfHit[];
}

/**
 * Deterministic xorshift32 PRNG for reproducible synthetic vectors and corpus generation.
 */
function createPrng(seed: number): () => number {
  let state = seed >>> 0 || 1;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    return (state >>> 0) / 0x100000000;
  };
}

/**
 * Generates a L2-normalized Float32Array of length `dim`.
 */
export function makeNormalizedVector(dim: number, rng: () => number, biasIndex?: number, biasWeight = 5.0): Float32Array {
  const vec = new Float32Array(dim);
  let sumSq = 0;
  for (let i = 0; i < dim; i++) {
    let val = rng() * 2 - 1;
    if (biasIndex !== undefined && i === biasIndex) {
      val += biasWeight;
    }
    vec[i] = val;
    sumSq += val * val;
  }
  const norm = Math.sqrt(sumSq) || 1;
  for (let i = 0; i < dim; i++) {
    vec[i] /= norm;
  }
  return vec;
}

/**
 * Mixes two vectors `a` and `b` with weights `wa` and `wb` and L2-normalizes the result.
 */
function blendVectors(a: Float32Array, b: Float32Array, wa: number, wb: number): Float32Array {
  const out = new Float32Array(a.length);
  let sumSq = 0;
  for (let i = 0; i < a.length; i++) {
    const v = a[i] * wa + b[i] * wb;
    out[i] = v;
    sumSq += v * v;
  }
  const norm = Math.sqrt(sumSq) || 1;
  for (let i = 0; i < out.length; i++) {
    out[i] /= norm;
  }
  return out;
}

/**
 * (1) Proves FTS5 virtual table creation (porter + trigram per 05-design.md §3.4)
 * and MATCH query with bm25() ranking in node:sqlite (DatabaseSync).
 */
export function runFts5Demo(dbPath: string): FtsDemoResult {
  const db = new DatabaseSync(dbPath);
  try {
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    const verRow = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };

    db.exec(`
      CREATE VIRTUAL TABLE fts_chunks USING fts5(
        chunk_id UNINDEXED,
        text,
        tokenize = 'porter unicode61'
      );
      CREATE VIRTUAL TABLE fts_chunks_trigram USING fts5(
        chunk_id UNINDEXED,
        text,
        tokenize = 'trigram'
      );
    `);

    const docs = [
      {
        id: "c-noise",
        text: "Dashboard canvas streams JPEG screencast frames over plain NATS live subjects.",
      },
      {
        id: "c-sparse",
        text: "The core ledger appends events to a SQLite database in WAL mode.",
      },
      {
        id: "c-dense",
        text: "Hash-chained ledger verification checks every ledger event hash in the core ledger chain.",
      },
    ];

    const insPorter = db.prepare("INSERT INTO fts_chunks(chunk_id, text) VALUES (?, ?)");
    const insTrigram = db.prepare("INSERT INTO fts_chunks_trigram(chunk_id, text) VALUES (?, ?)");
    for (const d of docs) {
      insPorter.run(d.id, d.text);
      insTrigram.run(d.id, d.text);
    }

    const rawHits = db
      .prepare(
        `SELECT chunk_id, text, bm25(fts_chunks) AS score
         FROM fts_chunks
         WHERE fts_chunks MATCH ?
         ORDER BY bm25(fts_chunks) ASC`,
      )
      .all("ledger") as Array<{ chunk_id: string; text: string; score: number }>;

    const rawTrigramHits = db
      .prepare(
        `SELECT chunk_id, text, bm25(fts_chunks_trigram) AS score
         FROM fts_chunks_trigram
         WHERE fts_chunks_trigram MATCH ?
         ORDER BY bm25(fts_chunks_trigram) ASC`,
      )
      .all("screencast") as Array<{ chunk_id: string; text: string; score: number }>;

    return {
      sqliteVersion: verRow.v,
      hits: rawHits.map((r) => ({ chunkId: r.chunk_id, text: r.text, bm25Score: r.score })),
      trigramHits: rawTrigramHits.map((r) => ({ chunkId: r.chunk_id, text: r.text, bm25Score: r.score })),
    };
  } finally {
    db.close();
  }
}

/**
 * (2) Proves loading sqlite-vec in node:sqlite (DatabaseSync with allowExtension: true)
 * and running a KNN query on 384-dim float vectors.
 */
export function runVectorKnnDemo(dbPath: string): VectorDemoResult {
  const db = new DatabaseSync(dbPath, { allowExtension: true });
  try {
    sqliteVec.load(db);
    // Lock extension loading back down after loading sqlite-vec.
    db.enableLoadExtension(false);

    const verRow = db.prepare("SELECT sqlite_version() AS sv, vec_version() AS vv").get() as {
      sv: string;
      vv: string;
    };

    // Test both text primary key (matching 05-design.md §3.4 vec_chunks.chunk_id)
    // and integer metadata column (requiring BigInt in node:sqlite).
    db.exec(`
      CREATE VIRTUAL TABLE vec_chunks USING vec0(
        chunk_id TEXT PRIMARY KEY,
        generation INTEGER,
        embedding float[${VECTOR_DIM}]
      );
    `);

    const rng = createPrng(42);
    const queryVec = makeNormalizedVector(VECTOR_DIM, rng, 0, 8.0);
    const targetVec = blendVectors(queryVec, makeNormalizedVector(VECTOR_DIM, rng), 0.99, 0.01);
    const mediumVec = blendVectors(queryVec, makeNormalizedVector(VECTOR_DIM, rng), 0.5, 0.5);
    const farVec = makeNormalizedVector(VECTOR_DIM, rng, 100, 8.0);

    const ins = db.prepare(
      "INSERT INTO vec_chunks(chunk_id, generation, embedding) VALUES (?, ?, ?)",
    );
    ins.run("c-far", 1n, farVec);
    ins.run("c-target", 1n, targetVec);
    ins.run("c-medium", 1n, mediumVec);

    const rows = db
      .prepare(
        `SELECT chunk_id, distance
         FROM vec_chunks
         WHERE embedding MATCH ? AND k = ?
         ORDER BY distance ASC`,
      )
      .all(queryVec, 3n) as Array<{ chunk_id: string; distance: number }>;

    return {
      sqliteVersion: verRow.sv,
      vecVersion: verRow.vv,
      loadablePath: sqliteVec.getLoadablePath(),
      hits: rows.map((r) => ({ chunkId: r.chunk_id, distance: r.distance })),
    };
  } finally {
    db.close();
  }
}

/**
 * Computes Reciprocal Rank Fusion (RRF) over FTS5 and vector KNN ranked lists:
 *   score(d) = 1 / (rrfK + rank_fts(d)) + 1 / (rrfK + rank_vec(d))
 * Ranks are 1-based.
 */
export function reciprocalRankFusion(
  ftsHits: Array<{ chunkId: string; score: number }>,
  vecHits: Array<{ chunkId: string; distance: number }>,
  rrfK = DEFAULT_RRF_K,
  topK = 10,
): RrfHit[] {
  const byId = new Map<string, RrfHit>();

  for (let i = 0; i < ftsHits.length; i++) {
    const rank = i + 1;
    const h = ftsHits[i];
    byId.set(h.chunkId, {
      chunkId: h.chunkId,
      rrfScore: 1 / (rrfK + rank),
      ftsRank: rank,
      vecRank: null,
      bm25Score: h.score,
      vecDistance: null,
    });
  }

  for (let i = 0; i < vecHits.length; i++) {
    const rank = i + 1;
    const h = vecHits[i];
    const existing = byId.get(h.chunkId);
    if (existing) {
      existing.rrfScore += 1 / (rrfK + rank);
      existing.vecRank = rank;
      existing.vecDistance = h.distance;
    } else {
      byId.set(h.chunkId, {
        chunkId: h.chunkId,
        rrfScore: 1 / (rrfK + rank),
        ftsRank: null,
        vecRank: rank,
        bm25Score: null,
        vecDistance: h.distance,
      });
    }
  }

  return Array.from(byId.values())
    .sort((a, b) => b.rrfScore - a.rrfScore || a.chunkId.localeCompare(b.chunkId))
    .slice(0, topK);
}

/**
 * (3) Proves a hybrid query merging FTS5 and 384-dim vector KNN results by RRF
 * over 1,000 synthetic rows on a real SQLite file in WAL mode, measuring timings.
 */
export function runHybridRrfBenchmark(
  dbPath: string,
  rowCount = 1000,
  rrfK = DEFAULT_RRF_K,
  candidateLimit = 25,
  topK = 10,
): HybridBenchmarkReport {
  const tInit0 = performance.now();
  const db = new DatabaseSync(dbPath, { allowExtension: true });
  try {
    sqliteVec.load(db);
    db.enableLoadExtension(false);
    db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");

    const verRow = db.prepare("SELECT sqlite_version() AS sv, vec_version() AS vv").get() as {
      sv: string;
      vv: string;
    };

    // Schema aligned with docs/spec/05-design.md section 3.4 (node.db: chunks, fts_chunks, vec_chunks).
    db.exec(`
      CREATE TABLE chunks (
        chunk_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        source_id TEXT NOT NULL,
        text TEXT NOT NULL,
        tokens INTEGER NOT NULL
      );
      CREATE VIRTUAL TABLE fts_chunks USING fts5(
        chunk_id UNINDEXED,
        text,
        tokenize = 'porter unicode61'
      );
      CREATE VIRTUAL TABLE vec_chunks USING vec0(
        chunk_id TEXT PRIMARY KEY,
        generation INTEGER,
        embedding float[${VECTOR_DIM}]
      );
    `);
    const tInit1 = performance.now();

    const rng = createPrng(20261120);
    const queryText = "cedar policy guardian escalation digest";
    const queryVector = makeNormalizedVector(VECTOR_DIM, rng, 7, 10.0);
    const orthogonalVector = makeNormalizedVector(VECTOR_DIM, rng, 200, 10.0);

    const topics = [
      "tailnet tsnet discovery peer identity overlord minion",
      "nats jetstream envelope signature ed25519 outbox drain",
      "chromium cdp screencast canvas overlay mask frame",
      "compaction capsule handover verbatim tail prefix cache",
      "systemd watchdog boot shim lkg rollback slot probation",
      "bwrap landlock seccomp nftables sandbox workspace uid",
      "plugin manifest stdio jsonrpc capability isolation",
      "vault secret aes255gcm egress proxy header redaction",
    ];

    const insChunk = db.prepare(
      "INSERT INTO chunks(chunk_id, source, source_id, text, tokens) VALUES (?, ?, ?, ?, ?)",
    );
    const insFts = db.prepare("INSERT INTO fts_chunks(chunk_id, text) VALUES (?, ?)");
    const insVec = db.prepare(
      "INSERT INTO vec_chunks(chunk_id, generation, embedding) VALUES (?, ?, ?)",
    );

    const tIngest0 = performance.now();
    db.exec("BEGIN IMMEDIATE TRANSACTION;");
    for (let i = 1; i <= rowCount; i++) {
      let chunkId: string;
      let text: string;
      let vec: Float32Array;

      if (i === 1) {
        // Hybrid needle: highest keyword density AND closest vector to queryVector
        chunkId = "chunk-0001-hybrid-needle";
        text =
          "Cedar policy guardian escalation digest: cedar policy guardian evaluates every escalation digest.";
        vec = blendVectors(queryVector, makeNormalizedVector(VECTOR_DIM, rng), 0.98, 0.02);
      } else if (i === 2) {
        // Keyword needle: strong keyword overlap, orthogonal vector
        chunkId = "chunk-0002-keyword-needle";
        text =
          "Escalation digest and cedar policy guardian rules verify the action digest in policy checks once.";
        vec = orthogonalVector;
      } else if (i === 3) {
        // Semantic vector needle: zero query keywords, very close vector to queryVector
        chunkId = "chunk-0003-vector-needle";
        text =
          "Deterministic authorization rules verify privileged helper requests using cryptographic action hashes.";
        vec = blendVectors(queryVector, makeNormalizedVector(VECTOR_DIM, rng), 0.94, 0.06);
      } else {
        chunkId = `chunk-${String(i).padStart(4, "0")}`;
        const topicA = topics[i % topics.length];
        const topicB = topics[(i * 3 + 1) % topics.length];
        const sprinkle = i % 50 === 0 ? "policy" : i % 75 === 0 ? "escalation" : "runtime";
        text = `Synthetic memory record ${i} covering ${topicA} and ${topicB} (${sprinkle}).`;
        vec = makeNormalizedVector(VECTOR_DIM, rng);
      }

      const tokens = text.split(/\s+/).length;
      insChunk.run(chunkId, "item", `evt-${i}`, text, BigInt(tokens));
      insFts.run(chunkId, text);
      insVec.run(chunkId, 1n, vec);
    }
    db.exec("COMMIT;");
    const tIngest1 = performance.now();

    // Prepared statements for the two legs + lookup
    const ftsStmt = db.prepare(`
      SELECT chunk_id, bm25(fts_chunks) AS score
      FROM fts_chunks
      WHERE fts_chunks MATCH ?
      ORDER BY bm25(fts_chunks) ASC
      LIMIT ?
    `);

    const vecStmt = db.prepare(`
      SELECT chunk_id, distance
      FROM vec_chunks
      WHERE embedding MATCH ? AND k = ?
      ORDER BY distance ASC
    `);

    const tFts0 = performance.now();
    const ftsRows = ftsStmt.all(queryText, BigInt(candidateLimit)) as Array<{
      chunk_id: string;
      score: number;
    }>;
    const tFts1 = performance.now();

    const tVec0 = performance.now();
    const vecRows = vecStmt.all(queryVector, BigInt(candidateLimit)) as Array<{
      chunk_id: string;
      distance: number;
    }>;
    const tVec1 = performance.now();

    const tRrf0 = performance.now();
    const fused = reciprocalRankFusion(
      ftsRows.map((r) => ({ chunkId: r.chunk_id, score: r.score })),
      vecRows.map((r) => ({ chunkId: r.chunk_id, distance: r.distance })),
      rrfK,
      topK,
    );
    const textStmt = db.prepare("SELECT text FROM chunks WHERE chunk_id = ?");
    for (const hit of fused) {
      const row = textStmt.get(hit.chunkId) as { text: string } | undefined;
      if (row) {
        hit.text = row.text;
      }
    }
    const tRrf1 = performance.now();

    // Also benchmark a single in-SQL hybrid RRF query using CTEs + window functions.
    // Note: FTS5 auxiliary functions like bm25() cannot be evaluated inside a window
    // function's OVER(...) clause in the same SELECT level, so fts_raw materializes
    // the top FTS5 matches first before fts_ranked assigns 1-based ranks.
    const sqlCteStmt = db.prepare(`
      WITH fts_raw AS MATERIALIZED (
        SELECT
          chunk_id,
          bm25(fts_chunks) AS bm25_score
        FROM fts_chunks
        WHERE fts_chunks MATCH ?
        ORDER BY bm25(fts_chunks) ASC
        LIMIT ?
      ),
      fts_ranked AS (
        SELECT
          chunk_id,
          bm25_score,
          ROW_NUMBER() OVER (ORDER BY bm25_score ASC) AS fts_rank
        FROM fts_raw
      ),
      vec_raw AS MATERIALIZED (
        SELECT
          chunk_id,
          distance AS vec_distance
        FROM vec_chunks
        WHERE embedding MATCH ? AND k = ?
        ORDER BY distance ASC
      ),
      vec_ranked AS (
        SELECT
          chunk_id,
          vec_distance,
          ROW_NUMBER() OVER (ORDER BY vec_distance ASC) AS vec_rank
        FROM vec_raw
      ),
      combined_ids AS (
        SELECT chunk_id FROM fts_ranked
        UNION
        SELECT chunk_id FROM vec_ranked
      )
      SELECT
        c.chunk_id,
        ch.text,
        f.fts_rank,
        f.bm25_score,
        v.vec_rank,
        v.vec_distance,
        (COALESCE(1.0 / (? + f.fts_rank), 0.0) + COALESCE(1.0 / (? + v.vec_rank), 0.0)) AS rrf_score
      FROM combined_ids c
      JOIN chunks ch ON ch.chunk_id = c.chunk_id
      LEFT JOIN fts_ranked f ON f.chunk_id = c.chunk_id
      LEFT JOIN vec_ranked v ON v.chunk_id = c.chunk_id
      ORDER BY rrf_score DESC, c.chunk_id ASC
      LIMIT ?
    `);

    const tSql0 = performance.now();
    const sqlRows = sqlCteStmt.all(
      queryText,
      BigInt(candidateLimit),
      queryVector,
      BigInt(candidateLimit),
      rrfK,
      rrfK,
      BigInt(topK),
    ) as Array<{
      chunk_id: string;
      text: string;
      fts_rank: number | null;
      bm25_score: number | null;
      vec_rank: number | null;
      vec_distance: number | null;
      rrf_score: number;
    }>;
    const tSql1 = performance.now();

    return {
      nodeVersion: process.version,
      sqliteVersion: verRow.sv,
      vecVersion: verRow.vv,
      platform: process.platform,
      arch: process.arch,
      rowCount,
      vectorDim: VECTOR_DIM,
      rrfK,
      timingsMs: {
        initAndLoadExt: tInit1 - tInit0,
        ingest1000Rows: tIngest1 - tIngest0,
        fts5Query: tFts1 - tFts0,
        vecKnnQuery: tVec1 - tVec0,
        rrfFusion: tRrf1 - tRrf0,
        hybridTotal: tFts1 - tFts0 + (tVec1 - tVec0) + (tRrf1 - tRrf0),
        sqlHybridCteQuery: tSql1 - tSql0,
      },
      topHits: fused,
      sqlCteTopHits: sqlRows.map((r) => ({
        chunkId: r.chunk_id,
        rrfScore: r.rrf_score,
        ftsRank: r.fts_rank,
        vecRank: r.vec_rank,
        bm25Score: r.bm25_score,
        vecDistance: r.vec_distance,
        text: r.text,
      })),
    };
  } finally {
    db.close();
  }
}

// CLI entry point when invoked directly (`node src/spike.ts`)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "x2-sqlite-cli-"));
  try {
    const fts = runFts5Demo(path.join(tmpDir, "fts5.db"));
    const vec = runVectorKnnDemo(path.join(tmpDir, "vec.db"));
    const hybrid = runHybridRrfBenchmark(path.join(tmpDir, "hybrid.db"), 1000);

    console.log("=== Spike X2: node:sqlite FTS5 + sqlite-vec + Hybrid RRF ===");
    console.log(
      JSON.stringify(
        {
          environment: {
            node: hybrid.nodeVersion,
            sqlite: hybrid.sqliteVersion,
            sqliteVec: hybrid.vecVersion,
            platform: `${hybrid.platform}-${hybrid.arch}`,
            extensionPath: vec.loadablePath,
          },
          fts5DemoTopHit: fts.hits[0],
          vecKnnDemoTopHit: vec.hits[0],
          hybridBenchmark1000Rows: {
            rowCount: hybrid.rowCount,
            vectorDim: hybrid.vectorDim,
            rrfK: hybrid.rrfK,
            timingsMs: {
              initAndLoadExt: Number(hybrid.timingsMs.initAndLoadExt.toFixed(3)),
              ingest1000Rows: Number(hybrid.timingsMs.ingest1000Rows.toFixed(3)),
              fts5Query: Number(hybrid.timingsMs.fts5Query.toFixed(3)),
              vecKnnQuery: Number(hybrid.timingsMs.vecKnnQuery.toFixed(3)),
              rrfFusion: Number(hybrid.timingsMs.rrfFusion.toFixed(3)),
              hybridTotal: Number(hybrid.timingsMs.hybridTotal.toFixed(3)),
              sqlHybridCteQuery: Number(hybrid.timingsMs.sqlHybridCteQuery.toFixed(3)),
            },
            top5Hits: hybrid.topHits.slice(0, 5),
          },
        },
        null,
        2,
      ),
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}
