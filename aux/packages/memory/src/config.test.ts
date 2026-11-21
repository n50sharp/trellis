import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";

import {
  configureEmbedder,
  HashEmbedder,
  ModelFilesError,
  parseMemoryEmbedderConfig,
  recall,
  remember,
  type Embedder,
  type EmbedGuardNotice,
} from "./index.ts";
import { fixture, NOW, type FakeLedger } from "./testdata/helpers.ts";
import type { NodeDb } from "./db.ts";

class GatedTestEmbedder implements Embedder {
  readonly id: string;
  readonly dim: number;
  readonly quantizer = "int8" as const;
  readonly licence = "Apache-2.0";
  readonly #inner: HashEmbedder;
  #release!: () => void;
  readonly #gate: Promise<void>;
  failOnBatch = Infinity;
  batches = 0;

  constructor(id: string, dim: number, gated = true) {
    this.id = id;
    this.dim = dim;
    this.#inner = new HashEmbedder({ id, dim });
    this.#gate = gated ? new Promise<void>((r) => (this.#release = r)) : Promise.resolve();
  }

  release(): void {
    this.#release();
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    this.batches++;
    if (this.batches > this.failOnBatch) throw new Error("onnx session failed");
    if (this.batches > 1) await this.#gate;
    return this.#inner.embed(texts);
  }
}

async function seedFacts(db: NodeDb, ledger: FakeLedger, count: number): Promise<void> {
  const src = ledger.userMsg("seed");
  for (let i = 0; i < count; i++) {
    await remember(
      db,
      { text: `deployment note ${i} about pipeline routing`, agent_id: "a1", source_event_ids: [src.event_id] },
      { append: ledger.append, now: () => NOW - 1000 },
    );
  }
}

test("parseMemoryEmbedderConfig validates [memory] embedder, model_id, dim and quantisation", () => {
  assert.deepEqual(parseMemoryEmbedderConfig({ embedder: "minilm" }), {
    mode: "minilm",
    modelId: "all-MiniLM-L6-v2@onnx-int8",
    dim: 384,
    quantisation: "int8",
  });
  assert.deepEqual(parseMemoryEmbedderConfig({ embedder: "onnx", model_id: "all-MiniLM-L6-v2", dim: 384, quantisation: "int8" }), {
    mode: "onnx",
    modelId: "all-MiniLM-L6-v2@onnx-int8",
    dim: 384,
    quantisation: "int8",
  });
  assert.deepEqual(parseMemoryEmbedderConfig({ embedder: "hash", dim: 128 }), {
    mode: "hash",
    modelId: "hash-v1-128",
    dim: 128,
    quantisation: "int8",
  });
  assert.deepEqual(parseMemoryEmbedderConfig({ embedder: "off" }), {
    mode: "off",
    modelId: null,
    dim: 0,
    quantisation: "int8",
  });

  assert.throws(
    () => parseMemoryEmbedderConfig({ embedder: "bogus" }),
    (e: unknown) => e instanceof ModelFilesError && e.code === "config",
  );
  assert.throws(
    () => parseMemoryEmbedderConfig({ embedder: "minilm", dim: 256 }),
    (e: unknown) => e instanceof ModelFilesError && e.code === "config",
  );
  assert.throws(
    () => parseMemoryEmbedderConfig({ embedder: "minilm", quantisation: "float32" }),
    (e: unknown) => e instanceof ModelFilesError && e.code === "config",
  );
});

test("configureEmbedder emits guard_notice and degrades cleanly when model files are missing", async (t) => {
  const { db, dir } = await fixture(t, { vectors: true });
  const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
  const notices: EmbedGuardNotice[] = [];

  const res = await configureEmbedder(
    db,
    { embedder: "minilm", model_dir: path.join(dir, "missing-model") },
    {
      log: (level, msg, fields) => logs.push({ level, msg, fields }),
      onGuardNotice: (n) => {
        notices.push(n);
      },
    },
  );

  assert.equal(res.fallbackUsed, true);
  assert.equal(res.embedder, null);
  assert.ok(res.error && res.error.includes("missing"));
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.kind, "denial_breaker");
  assert.match(notices[0]!.detail, /all-MiniLM-L6-v2@onnx-int8/);
  assert.ok(logs.some((l) => l.level === "error" && l.msg.includes("failed to load local ONNX embedder")));
});

test("generation switch on config edit: queries never read a partial generation, logs progress, and emits guard_notice on failure", async (t) => {
  const f = await fixture(t, { vectors: true });
  const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
  const notices: EmbedGuardNotice[] = [];

  // 1. Start with hash embedder (gen 1) and seed 5 facts.
  const r1 = await configureEmbedder(f.db, "hash", {
    log: (level, msg, fields) => logs.push({ level, msg, fields }),
    onGuardNotice: (n) => {
      notices.push(n);
    },
  });
  await f.db.embeddings.whenIdle();
  assert.equal(r1.generation?.generation, 1);
  await seedFacts(f.db, f.ledger, 5);
  assert.equal(f.db.embeddings.queryGeneration()?.generation, 1);

  // 2. Edit config to minilm (gated after batch 1 so gen 2 is partially embedded in vec_chunks_g2!).
  f.db.embeddings.batchSize = 2;
  const partialMini = new GatedTestEmbedder("all-MiniLM-L6-v2@onnx-int8", 384, true);
  const r2 = await configureEmbedder(f.db, "minilm", {
    log: (level, msg, fields) => logs.push({ level, msg, fields }),
    onGuardNotice: (n) => {
      notices.push(n);
    },
    loadMiniLm: async () => partialMini,
  });
  assert.equal(r2.fallbackUsed, false);
  assert.equal(r2.generation?.generation, 2);

  // Let batch 1 finish and block on batch 2: vec_chunks_g2 has 2 rows (partial), state is still "building".
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(f.db.embeddings.countVectors(2), 2, "gen 2 has partial vectors written");
  assert.equal(f.db.embeddings.queryGeneration()?.generation, 1, "queries must NEVER read partial gen 2");
  const searchWhileBuilding = await f.db.embeddings.search("pipeline routing", 5);
  assert.equal(searchWhileBuilding?.generation, 1);
  const recallWhileBuilding = await recall(f.db, { text: "pipeline routing", agent_id: "a1", k: 3, now: NOW });
  assert.ok(recallWhileBuilding.length > 0);

  // Complete gen 2: queries switch to gen 2 and progress logs are recorded.
  partialMini.release();
  await f.db.embeddings.whenIdle();
  assert.equal(f.db.embeddings.queryGeneration()?.generation, 2);
  assert.equal(f.db.embeddings.countVectors(2), 5);
  assert.ok(logs.some((l) => l.msg === "re-embed generation started" && l.fields?.generation === 2));
  assert.ok(logs.some((l) => l.msg === "re-embed progress" && l.fields?.generation === 2));
  assert.ok(logs.some((l) => l.msg === "re-embed complete" && l.fields?.generation === 2));
  assert.equal(notices.length, 0);

  // Verify every vector row in gen 2 carries model_id, dim, quantizer.
  const vecRows = f.db.db
    .prepare("SELECT generation, model_id, dim, quantizer FROM vec_chunks_g2")
    .all() as Array<{ generation: number; model_id: string; dim: number; quantizer: string }>;
  assert.equal(vecRows.length, 5);
  for (const row of vecRows) {
    assert.deepEqual(
      { generation: row.generation, model_id: row.model_id, dim: row.dim, quantizer: row.quantizer },
      {
        generation: 2,
        model_id: "all-MiniLM-L6-v2@onnx-int8",
        dim: 384,
        quantizer: "int8",
      },
    );
  }

  // 3. A failing background re-embed (gen 3) keeps gen 2 active and emits guard_notice once.
  const crashy = new GatedTestEmbedder("all-MiniLM-L6-v2@onnx-custom", 384, false);
  crashy.failOnBatch = 1;
  await configureEmbedder(
    f.db,
    { embedder: "minilm" },
    {
      log: (level, msg, fields) => logs.push({ level, msg, fields }),
      onGuardNotice: (n) => {
        notices.push(n);
      },
      loadMiniLm: async () => crashy,
    },
  );
  await f.db.embeddings.whenIdle();
  assert.equal(f.db.embeddings.queryGeneration()?.generation, 2, "failed gen 3 never replaces complete gen 2");
  assert.equal(notices.length, 1);
  assert.equal(notices[0]!.kind, "denial_breaker");
  assert.match(notices[0]!.detail, /onnx session failed/);
  assert.ok(logs.some((l) => l.level === "error" && l.msg === "re-embed failed"));
});

test("cross-restart config switch keeps complete hash generation serving queries until new generation completes", async (t) => {
  const f = await fixture(t, { vectors: true });
  await configureEmbedder(f.db, "hash");
  await f.db.embeddings.whenIdle();
  await seedFacts(f.db, f.ledger, 4);
  assert.equal(f.db.embeddings.queryGeneration()?.generation, 1);
  await f.db.close();

  const db2 = f.open(true);
  db2.embeddings.batchSize = 2;
  const gated = new GatedTestEmbedder("all-MiniLM-L6-v2@onnx-int8", 384, true);
  await configureEmbedder(db2, "minilm", { loadMiniLm: async () => gated });
  await new Promise((r) => setTimeout(r, 30));

  assert.equal(db2.embeddings.queryGeneration()?.generation, 1, "reopened db keeps complete hash gen 1 while gen 2 builds");
  assert.equal((await db2.embeddings.search("pipeline routing", 3))?.generation, 1);

  gated.release();
  await db2.embeddings.whenIdle();
  assert.equal(db2.embeddings.queryGeneration()?.generation, 2);
});
