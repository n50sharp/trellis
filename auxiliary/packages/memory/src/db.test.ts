import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { openNodeDb, SCHEMA_VERSION } from "./db.ts";
import { HashEmbedder } from "./embed.ts";
import { fixture, tempDirOnly } from "./testdata/helpers.ts";

test("schema: design 3.4 tables, migrations with schema_version, WAL and synchronous=FULL", async (t) => {
  const { db } = await fixture(t);
  const names = (db.db.prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view')").all() as { name: string }[]).map(
    (r) => r.name,
  );
  for (const want of [
    "migrations",
    "memory_items",
    "chunks",
    "fts_chunks",
    "fts_chunks_tri",
    "embedding_generations",
    "capsules",
    "sessions",
    "projection_cursor",
  ]) {
    assert.ok(names.includes(want), `missing table ${want}`);
  }
  const mig = db.db.prepare("SELECT schema_version, name FROM migrations").all() as { schema_version: number }[];
  assert.deepEqual(mig.map((m) => m.schema_version), [1]);
  assert.equal(db.schemaVersion(), SCHEMA_VERSION);
  assert.equal((db.db.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode, "wal");
  assert.equal((db.db.prepare("PRAGMA synchronous").get() as { synchronous: number }).synchronous, 2);

  const itemCols = (db.db.prepare("PRAGMA table_info(memory_items)").all() as { name: string }[]).map((c) => c.name);
  for (const c of ["item_id", "agent_id", "scope", "project", "sensitivity", "text", "confidence", "importance", "valid_from", "valid_to", "supersedes", "source_event_ids", "fleet_version"]) {
    assert.ok(itemCols.includes(c), `memory_items.${c}`);
  }
  const sesCols = (db.db.prepare("PRAGMA table_info(sessions)").all() as { name: string }[]).map((c) => c.name);
  assert.deepEqual(sesCols, ["session_id", "agent_id", "title", "origin", "started_at", "last_event_seq"]);
  // origin is human|automation only
  assert.throws(() =>
    db.db.prepare("INSERT INTO sessions VALUES ('x', 'a', 't', 'robot', '2026', 1)").run(),
  );
});

test("migrations run once: reopening keeps data and the single migration row", async (t) => {
  const f = await fixture(t);
  f.db.setCursor(42);
  await f.db.close();
  const db2 = f.open();
  assert.equal(db2.cursor(), 42);
  assert.equal((db2.db.prepare("SELECT COUNT(*) AS n FROM migrations").get() as { n: number }).n, 1);
});

test("vectors on: sqlite-vec loaded, then extension loading is locked", async (t) => {
  const { db } = await fixture(t, { vectors: true });
  assert.equal(db.vectors.enabled, true);
  assert.match(db.vectors.version ?? "", /^v0\.1\.9/);
  assert.throws(() => db.db.loadExtension("does-not-matter"));
  const g = db.embeddings.setEmbedder(new HashEmbedder({ dim: 16 }));
  assert.ok(g !== null);
  const vt = db.db.prepare("SELECT name FROM sqlite_master WHERE name = ?").get(`vec_chunks_g${g.generation}`);
  assert.ok(vt !== undefined, "per-generation vec0 table created");
});

test("vectors off: everything but vector search works and status() says why", async (t) => {
  const { db } = await fixture(t, { vectors: false });
  const s = db.status();
  assert.equal(s.vectors.enabled, false);
  assert.match(s.vectors.reason ?? "", /disabled/);
  assert.equal(db.embeddings.setEmbedder(new HashEmbedder()), null);
  assert.equal(s.query_generation, null);
  assert.throws(() => db.db.loadExtension("x"));
});

test("sqlite-vec failing to load degrades to keyword-only with the reason", async (t) => {
  const dir = await tempDirOnly(t);
  const db = openNodeDb(join(dir, "node.db"), { vectors: true, extensionPath: join(dir, "no-such-vec0") });
  try {
    assert.equal(db.vectors.enabled, false);
    assert.match(db.status().vectors.reason ?? "", /sqlite-vec failed to load/);
    assert.throws(() => db.db.loadExtension("x"));
  } finally {
    await db.close();
  }
});
