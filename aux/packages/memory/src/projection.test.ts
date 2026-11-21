import { test } from "node:test";
import assert from "node:assert/strict";
import { HashEmbedder } from "./embed.ts";
import { Projector } from "./projection.ts";
import { historySearch, recall } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, NOW, type FakeLedger } from "./testdata/helpers.ts";
import type { NodeDb } from "./db.ts";

function seed(ledger: FakeLedger): void {
  const u1 = ledger.userMsg("Please rotate the staging database credentials tonight");
  ledger.assistantMsg("I will rotate the staging credentials after the backup finishes");
  ledger.push({ kind: "tool_call", payload: { tool_call_id: "c1", tool: "shell", args: { cmd: "pg_dump staging > /backups/s.sql" } } });
  ledger.push({ kind: "tool_result", payload: { tool_call_id: "c1", ok: true, content: [{ type: "text", text: "dump done: 4471 rows" }] } });
  ledger.push({ kind: "usage", payload: { provider: "p", model: "m", input: 1, output: 1 } });
  ledger.push({ kind: "tool_result", sensitivity: "secret", payload: { tool_call_id: "c2", ok: true, content: "password=hunter2-SECRET" } });
  ledger.push({
    kind: "memory_write",
    payload: {
      item_id: "item-1",
      op: "add",
      scope: "node",
      sensitivity: "internal",
      text: "Staging backups live in /backups on the NAS",
      valid_from: "2026-11-01T00:00:10.000Z",
      importance: 0.8,
      source_event_ids: [u1.event_id],
    },
  });
  ledger.push({
    kind: "capsule_created",
    payload: {
      capsule_id: "cap-1",
      level: "segment",
      covers: [ledger.events[0]!.event_id, ledger.events[3]!.event_id],
      fields: { summary: "Rotated staging credentials after a pg_dump backup", identifiers: ["pg_dump"] },
      model: "m",
      prompt_version: 1,
    },
  });
  ledger.userMsg("nightly cron report", { session_id: "s-cron", principal: "cron:job-1" });
  ledger.push({
    kind: "memory_write",
    agent_id: "a2",
    sensitivity: "secret",
    payload: {
      item_id: "item-secret",
      op: "add",
      scope: "node",
      sensitivity: "secret",
      text: "The vault unseal hint for staging",
      valid_from: "2026-11-01T00:00:20.000Z",
      source_event_ids: [u1.event_id],
    },
  });
}

function counts(db: NodeDb) {
  const n = (t: string) => (db.db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  return { chunks: n("chunks"), items: n("memory_items"), capsules: n("capsules"), sessions: n("sessions"), events: n("ledger_events") };
}

test("projection indexes event text, capsules and memory items from the cursor", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  seed(ledger);
  const p = new Projector({ db, read: ledger.read, batch: 3 });
  const r = await p.sync();
  assert.equal(r.applied, ledger.events.length);
  assert.equal(r.cursor, ledger.events.length);
  assert.equal(db.cursor(), ledger.events.length);

  const kinds = (db.db.prepare("SELECT source, kind, session_id, agent_id, seq, ts FROM chunks ORDER BY rid").all() as {
    source: string;
    kind: string;
  }[]).map((c) => `${c.source}:${c.kind}`);
  assert.deepEqual(kinds, [
    "event:user_msg",
    "event:assistant_msg",
    "event:tool_call",
    "event:tool_result",
    "item:memory_write",
    "capsule:capsule_created",
    "event:user_msg",
    "item:memory_write",
  ]);
  // secret tool output never becomes chunk text
  const all = (db.db.prepare("SELECT text FROM chunks").all() as { text: string }[]).map((r) => r.text).join("\n");
  assert.ok(!all.includes("hunter2"));
  // capsule covers resolved to seqs
  const cap = db.db.prepare("SELECT covers_first_seq, covers_last_seq, level FROM capsules").get() as Record<string, unknown>;
  assert.deepEqual({ ...cap }, { covers_first_seq: 1, covers_last_seq: 4, level: "segment" });
  // sessions: origin from the principal
  const ses = db.db.prepare("SELECT session_id, origin, title, last_event_seq FROM sessions ORDER BY session_id").all();
  assert.deepEqual(ses.map((s) => ({ ...s })), [
    { session_id: "s-cron", origin: "automation", title: "nightly cron report", last_event_seq: 9 },
    { session_id: "s1", origin: "human", title: "Please rotate the staging database credentials tonight", last_event_seq: 10 },
  ]);

  // nothing new: a second sync applies nothing
  assert.equal((await p.sync()).applied, 0);
});

test("projection is idempotent per event id (replays and overlapping reads add nothing)", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  seed(ledger);
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  const before = counts(db);
  assert.equal(p.apply(ledger.events), 0);
  db.setCursor(0);
  assert.equal((await p.sync()).applied, 0);
  assert.deepEqual(counts(db), before);
});

test("memory_write update replaces the item chunk; close sets valid_to and keeps the row", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("note this");
  const base = { item_id: "it", scope: "node", sensitivity: "internal", valid_from: "2026-11-01T00:00:00.000Z", source_event_ids: [src.event_id] };
  ledger.push({ kind: "memory_write", payload: { ...base, op: "add", text: "the build uses go 1.27" } });
  ledger.push({ kind: "memory_write", payload: { ...base, op: "update", text: "the build uses go 1.28" } });
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  const chunks = db.db.prepare("SELECT text FROM chunks WHERE source = 'item'").all() as { text: string }[];
  assert.deepEqual(chunks.map((c) => c.text), ["the build uses go 1.28"]);
  ledger.push({ kind: "memory_write", payload: { ...base, op: "close", text: "", reason: "wrong", valid_to: "2026-11-02T00:00:00.000Z" } });
  await p.sync();
  const row = db.db.prepare("SELECT text, valid_to, close_reason, event_ids FROM memory_items").get() as Record<string, string>;
  assert.equal(row.text, "the build uses go 1.28");
  assert.equal(row.valid_to, "2026-11-02T00:00:00.000Z");
  assert.equal(row.close_reason, "wrong");
  assert.equal((JSON.parse(row.event_ids) as string[]).length, 3);
});

test("rebuild drops derived tables, replays from seq 0 and gives identical recall output", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(new HashEmbedder({ dim: 128 }));
  await db.embeddings.whenIdle();
  seed(ledger);
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  // a live remember indexed from receipts, then seen again by the projector
  const src = ledger.events[0]!.event_id;
  await remember(db, { text: "The staging NAS is called nas-04 in rack two", agent_id: "a1", source_event_ids: [src], importance: 0.9 }, {
    append: ledger.append,
    now: () => NOW - 86_400_000,
  });
  await p.sync();
  assert.equal(db.status().query_generation, 1);

  const queries = ["staging backups", "nas-04", "credentials rotate", "4471", "vault unseal"];
  const run = async () => {
    const out = [];
    for (const text of queries) {
      out.push(await recall(db, { text, agent_id: "a1", k: 10, now: NOW, sources: ["item", "event", "capsule"] }));
      out.push(await recall(db, { text, agent_id: "a2", k: 10, now: NOW }));
    }
    out.push(historySearch(db, { query: "staging credentials", agent_id: "a1" }));
    return out;
  };
  const before = await run();
  const countsBefore = counts(db);
  const vecBefore = db.status().generations.map((g) => g.embedded);
  assert.ok(before.some((r) => Array.isArray(r) && r.length > 0));

  const reads = ledger.reads;
  const r = await p.rebuild();
  assert.ok(ledger.reads > reads, "rebuild reads the ledger again");
  assert.equal(r.cursor, ledger.events.length);
  assert.deepEqual(counts(db), countsBefore);
  assert.deepEqual(db.status().generations.map((g) => g.embedded), vecBefore);
  assert.deepEqual(await run(), before);
});

test("rebuild works with vectors off (keyword-only) and after the file is deleted", async (t) => {
  const f = await fixture(t, { vectors: false });
  seed(f.ledger);
  await new Projector({ db: f.db, read: f.ledger.read }).sync();
  const q = { text: "staging backups NAS", agent_id: "a1", k: 5, now: NOW };
  const before = await recall(f.db, q);
  assert.equal(before[0]?.ref, "item-1");
  await f.db.close();
  const { rm } = await import("node:fs/promises");
  for (const suffix of ["", "-wal", "-shm"]) await rm(f.path + suffix, { force: true });
  const db2 = f.open(false);
  assert.equal(db2.cursor(), 0);
  await new Projector({ db: db2, read: f.ledger.read }).sync();
  assert.deepEqual(await recall(db2, q), before);
});
