import { test } from "node:test";
import assert from "node:assert/strict";
import { HashEmbedder, l2normalise, quantizeInt8, SqliteVectorIndex, type Embedder } from "./embed.ts";
import { recall } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, NOW, type FakeLedger } from "./testdata/helpers.ts";
import type { NodeDb } from "./db.ts";

test("HashEmbedder is deterministic and L2-normalised; quantiser maps to int8", async () => {
  const e = new HashEmbedder({ dim: 64 });
  const [a, b] = await e.embed(["Hello world deploy", "Hello world deploy"]);
  assert.deepEqual(a, b);
  let s = 0;
  for (const x of a!) s += x * x;
  assert.ok(Math.abs(s - 1) < 1e-5);
  assert.equal(e.id, "hash-v1-64");
  assert.equal(e.quantizer, "int8");
  const q = quantizeInt8(l2normalise(new Float32Array([3, -4, 0])));
  assert.deepEqual([...q], [76, -102, 0]);
  assert.deepEqual([...quantizeInt8(new Float32Array([2, -2]))], [127, -127]);
});

class GatedEmbedder implements Embedder {
  readonly quantizer = "int8" as const;
  readonly licence = "test";
  readonly inner: HashEmbedder;
  calls: string[][] = [];
  #open!: () => void;
  #gate: Promise<void>;
  failAfter = Infinity;

  readonly id: string;
  readonly dim: number;

  constructor(id: string, dim: number, gated = true) {
    this.id = id;
    this.dim = dim;
    this.inner = new HashEmbedder({ dim, id });
    this.#gate = gated ? new Promise((r) => (this.#open = r)) : Promise.resolve();
  }

  release(): void {
    this.#open();
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    this.calls.push(texts);
    if (this.calls.length > this.failAfter) throw new Error("model crashed");
    await this.#gate;
    return this.inner.embed(texts);
  }
}

async function addFacts(db: NodeDb, ledger: FakeLedger, n: number, prefix = "fact"): Promise<void> {
  const src = ledger.userMsg("seed");
  for (let i = 0; i < n; i++) {
    await remember(db, { text: `${prefix} number ${i} about the deploy pipeline`, agent_id: "a1", source_event_ids: [src.event_id] }, { append: ledger.append });
  }
}

function vecRows(db: NodeDb, generation: number) {
  return db.db.prepare(`SELECT chunk_id, generation, model_id, dim, quantizer FROM vec_chunks_g${generation}`).all() as {
    chunk_id: string;
    generation: number;
    model_id: string;
    dim: number;
    quantizer: string;
  }[];
}

test("generation switch: queries keep the old complete generation until the new one completes", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  const g1 = db.embeddings.setEmbedder(new HashEmbedder({ dim: 64, id: "model-A" }))!;
  assert.equal(g1.state, "building");
  await db.embeddings.whenIdle();
  assert.equal(db.embeddings.queryGeneration()?.generation, g1.generation);
  await addFacts(db, ledger, 5);
  assert.equal(vecRows(db, g1.generation).length, 5, "complete generation embeds new items synchronously");

  const b = new GatedEmbedder("model-B", 32);
  db.embeddings.batchSize = 2;
  const g2 = db.embeddings.setEmbedder(b)!;
  assert.equal(g2.generation, g1.generation + 1);
  assert.equal(g2.state, "building");
  await new Promise((r) => setImmediate(r));
  // B is building (blocked): queries still use A, and still find things by vector
  assert.equal(db.embeddings.queryGeneration()?.generation, g1.generation);
  const s = await db.embeddings.search("deploy pipeline fact", 10);
  assert.equal(s?.generation, g1.generation);
  assert.ok((s?.hits.length ?? 0) > 0);
  assert.ok((await recall(db, { text: "deploy pipeline", agent_id: "a1", k: 3, now: NOW })).length > 0);
  // a new item while B builds goes into A now (and into B through its loop later)
  await addFacts(db, ledger, 1, "late");
  assert.equal(vecRows(db, g1.generation).length, 6);
  const st = db.status();
  assert.deepEqual(st.generations.map((g) => [g.generation, g.state]), [[g1.generation, "complete"], [g2.generation, "building"]]);

  b.release();
  await db.embeddings.whenIdle();
  assert.equal(db.embeddings.queryGeneration()?.generation, g2.generation);
  assert.ok(b.calls.length >= 3, "re-embedded in batches");
  assert.ok(b.calls.every((c) => c.length <= 2));
  // old generation pruned once the new one is complete
  assert.deepEqual(db.status().generations.map((g) => g.generation), [g2.generation]);
  const rows = vecRows(db, g2.generation);
  assert.equal(rows.length, db.status().chunks);
  for (const r of rows) {
    assert.deepEqual({ generation: r.generation, model_id: r.model_id, dim: r.dim, quantizer: r.quantizer }, {
      generation: g2.generation,
      model_id: "model-B",
      dim: 32,
      quantizer: "int8",
    });
  }
  assert.equal((await db.embeddings.search("deploy pipeline", 3))?.generation, g2.generation);
});

test("re-embed is resumable from the last chunk after a crash or restart", async (t) => {
  const f = await fixture(t, { vectors: true });
  await addFacts(f.db, f.ledger, 7);
  const crashy = new GatedEmbedder("model-C", 16, false);
  crashy.failAfter = 2;
  f.db.embeddings.batchSize = 3;
  const g = f.db.embeddings.setEmbedder(crashy)!;
  await f.db.embeddings.whenIdle();
  assert.equal(f.db.embeddings.lastError?.message, "model crashed");
  assert.equal(f.db.status().generations[0]?.state, "building");
  assert.equal(vecRows(f.db, g.generation).length, 6);
  assert.equal(f.db.embeddings.queryGeneration(), null, "no complete generation: keyword-only");
  await f.db.close();

  const db2 = f.open(true);
  db2.embeddings.batchSize = 3;
  const healthy = new GatedEmbedder("model-C", 16, false);
  const again = db2.embeddings.setEmbedder(healthy)!;
  assert.equal(again.generation, g.generation, "same model reuses its generation");
  await db2.embeddings.whenIdle();
  assert.deepEqual(healthy.calls.map((c) => c.length), [1], "only the chunk after last_rid is embedded");
  assert.equal(db2.embeddings.queryGeneration()?.generation, g.generation);
  assert.equal(vecRows(db2, g.generation).length, 7);
});

test("SqliteVectorIndex implements VectorIndex: upsert, search with id filter, delete", async (t) => {
  const { db } = await fixture(t, { vectors: true });
  const g = db.embeddings.setEmbedder(new HashEmbedder({ dim: 8, id: "tiny" }))!;
  await db.embeddings.whenIdle();
  const idx = db.embeddings.index(g.generation) as SqliteVectorIndex;
  assert.equal((await idx.generation()).modelId, "tiny");
  const v = (xs: number[]) => l2normalise(new Float32Array(xs));
  await idx.upsert([
    { id: "x", vector: v([1, 0, 0, 0, 0, 0, 0, 0]) },
    { id: "y", vector: v([0, 1, 0, 0, 0, 0, 0, 0]) },
    { id: "z", vector: quantizeInt8(v([1, 1, 0, 0, 0, 0, 0, 0])) },
  ]);
  const hits = await idx.search(v([1, 0.1, 0, 0, 0, 0, 0, 0]), 3);
  assert.deepEqual(hits.map((h) => h.id), ["x", "z", "y"]);
  assert.ok(hits[0]!.score > 0.99);
  assert.deepEqual((await idx.search(v([1, 0, 0, 0, 0, 0, 0, 0]), 3, { ids: ["y"] })).map((h) => h.id), ["y"]);
  await idx.upsert([{ id: "x", vector: v([0, 0, 1, 0, 0, 0, 0, 0]) }]);
  assert.equal((await idx.search(v([1, 0, 0, 0, 0, 0, 0, 0]), 1))[0]?.id, "z");
  await idx.delete(["x", "z"]);
  assert.deepEqual((await idx.search(v([1, 0, 0, 0, 0, 0, 0, 0]), 3)).map((h) => h.id), ["y"]);
  await assert.rejects(idx.upsert([{ id: "bad", vector: new Float32Array(3) }]), /dim/);
});
