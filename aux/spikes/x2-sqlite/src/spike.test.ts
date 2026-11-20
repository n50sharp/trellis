// Spike X2 tests: node:sqlite FTS5 + sqlite-vec + RRF hybrid recall over 1,000 synthetic rows.
// Spec citations:
// - docs/spec/03-architecture.md section 7.1, section 12 (ADR-004), section 14 (Spike X2)
// - docs/spec/05-design.md section 3.4 (node.db chunks, fts_chunks, vec_chunks), section 6.1 (VectorIndex)
// - docs/spec/01-prd.md E03-S01 (hybrid keyword + vector search)

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  VECTOR_DIM,
  runFts5Demo,
  runVectorKnnDemo,
  runHybridRrfBenchmark,
  reciprocalRankFusion,
} from "./spike.ts";

function withTempDir(prefix: string, fn: (dir: string) => void): void {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  try {
    fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("(1) node:sqlite FTS5 virtual table create + MATCH query with bm25 ranking", () => {
  withTempDir("x2-fts5-", (dir) => {
    const dbPath = path.join(dir, "fts5-test.db");
    const result = runFts5Demo(dbPath);

    assert.ok(fs.existsSync(dbPath), "SQLite database file must exist on disk");
    assert.ok(result.hits.length >= 2, "Expected at least 2 FTS5 MATCH hits");

    // In SQLite FTS5, bm25() returns negative values where more negative = higher relevance.
    assert.equal(
      result.hits[0].chunkId,
      "c-dense",
      "Document with highest keyword density should rank #1 under bm25()",
    );
    for (let i = 0; i < result.hits.length; i++) {
      assert.ok(
        result.hits[i].bm25Score < 0,
        `Expected negative bm25 score at rank ${i + 1}, got ${result.hits[i].bm25Score}`,
      );
      if (i > 0) {
        assert.ok(
          result.hits[i - 1].bm25Score <= result.hits[i].bm25Score,
          "FTS5 results must be ordered by ascending (most negative first) bm25 score",
        );
      }
    }
    assert.ok(result.trigramHits.length >= 1, "Expected trigram FTS5 table to match substring");
  });
});

test("(2) node:sqlite loads sqlite-vec (allowExtension: true) and runs 384-dim float KNN query", () => {
  withTempDir("x2-vec-", (dir) => {
    // Verify that default allowExtension: false blocks loadExtension.
    const lockedDb = new DatabaseSync(path.join(dir, "locked.db"));
    assert.throws(
      () => {
        lockedDb.loadExtension("nonexistent");
      },
      /extension/i,
      "DatabaseSync without allowExtension: true must reject loadExtension",
    );
    lockedDb.close();

    const dbPath = path.join(dir, "vec-test.db");
    const result = runVectorKnnDemo(dbPath);

    assert.equal(VECTOR_DIM, 384, "Vector dimension must be 384");
    assert.match(result.vecVersion, /^v?0\.1\.9$/, "Expected pinned sqlite-vec 0.1.9");
    assert.equal(result.hits.length, 3, "Expected k=3 KNN results");
    assert.equal(result.hits[0].chunkId, "c-target", "Closest 384-dim vector must rank #1");
    assert.ok(result.hits[0].distance < 0.05, `Expected tiny distance for target, got ${result.hits[0].distance}`);

    for (let i = 1; i < result.hits.length; i++) {
      assert.ok(
        result.hits[i - 1].distance <= result.hits[i].distance,
        "KNN results must be ordered by ascending distance",
      );
    }
  });
});

test("(3) hybrid query merges FTS5 and 384-dim vector results via RRF over 1,000 synthetic rows", () => {
  // Unit-check RRF formula directly
  const unitFused = reciprocalRankFusion(
    [{ chunkId: "a", score: -5.0 }, { chunkId: "b", score: -2.0 }],
    [{ chunkId: "a", distance: 0.1 }, { chunkId: "c", distance: 0.2 }],
    60,
    10,
  );
  assert.equal(unitFused[0].chunkId, "a");
  assert.ok(Math.abs(unitFused[0].rrfScore - (1 / 61 + 1 / 61)) < 1e-12);

  withTempDir("x2-hybrid-", (dir) => {
    const dbPath = path.join(dir, "hybrid-1000.db");
    const report = runHybridRrfBenchmark(dbPath, 1000);

    console.log(
      `[Spike X2 Timings] sqlite=${report.sqliteVersion} sqlite-vec=${report.vecVersion} rows=${report.rowCount} dim=${report.vectorDim} | ` +
        `init=${report.timingsMs.initAndLoadExt.toFixed(2)}ms ` +
        `ingest1000=${report.timingsMs.ingest1000Rows.toFixed(2)}ms ` +
        `fts5=${report.timingsMs.fts5Query.toFixed(3)}ms ` +
        `vecKnn=${report.timingsMs.vecKnnQuery.toFixed(3)}ms ` +
        `rrfMerge=${report.timingsMs.rrfFusion.toFixed(3)}ms ` +
        `hybridTotal=${report.timingsMs.hybridTotal.toFixed(3)}ms ` +
        `sqlHybridCte=${report.timingsMs.sqlHybridCteQuery.toFixed(3)}ms`,
    );

    assert.equal(report.rowCount, 1000, "Must populate exactly 1,000 rows");
    assert.equal(report.vectorDim, 384, "Must use 384-dim float vectors");
    assert.ok(report.topHits.length >= 5, "Expected at least 5 fused hits");

    // The hybrid needle matches both FTS5 (#1) and vector KNN (#1), so RRF must rank it #1.
    assert.equal(
      report.topHits[0].chunkId,
      "chunk-0001-hybrid-needle",
      "Hybrid needle (top in both FTS5 and vector search) must rank #1 in RRF",
    );
    assert.equal(report.topHits[0].ftsRank, 1);
    assert.equal(report.topHits[0].vecRank, 1);

    const topIds = new Set(report.topHits.slice(0, 5).map((h) => h.chunkId));
    assert.ok(
      topIds.has("chunk-0002-keyword-needle"),
      "Keyword-only needle must appear in top 5 RRF results",
    );
    assert.ok(
      topIds.has("chunk-0003-vector-needle"),
      "Semantic vector-only needle must appear in top 5 RRF results",
    );

    // SQL CTE RRF and JS RRF must agree on top hit
    assert.equal(
      report.sqlCteTopHits[0].chunkId,
      "chunk-0001-hybrid-needle",
      "SQL CTE hybrid RRF query must also rank the hybrid needle #1",
    );
  });
});
