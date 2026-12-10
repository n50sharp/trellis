// Card D4: recall abstains when nothing relevant is stored.
// Tests for abstention on weak single-word matches via IDF-weighted coverage (min_idf_cov) and min_rel,
// while keeping strong keyword/two-list, strong vector (>= 0.35), and date-window hits.

import assert from "node:assert/strict";
import { test } from "node:test";
import { HashEmbedder, type Embedder } from "./embed.ts";
import { loadEvalCases, loadFixtureEvents, loadFloors, projectFixture, runEval } from "./eval.ts";
import { Projector } from "./projection.ts";
import { recall, RECALL_WEIGHTS } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, NOW } from "./testdata/helpers.ts";

test("MEMEVAL abstain >= 0.83 with recall_at5 within 0.02 of baseline (0.762)", async (t) => {
  const events = await loadFixtureEvents();
  const cases = await loadEvalCases();
  const floors = await loadFloors();
  const { db } = await fixture(t, { vectors: false });
  await projectFixture(db, events);

  const report = await runEval(db, cases, { mode: "keyword" });
  console.log(`MEMEVAL abstain=${report.abstain.toFixed(3)} recall_at5=${report.recall_at5.toFixed(3)}`);

  assert.ok(report.abstain >= 0.83, `abstain ${report.abstain.toFixed(3)} < 0.83`);
  assert.ok(
    report.recall_at5 >= 0.762 - 0.02,
    `recall_at5 ${report.recall_at5.toFixed(3)} dropped more than 0.02 below 0.762`,
  );
  assert.ok(typeof floors?.eval?.recall_at5 === "number", "floors.json must define eval.recall_at5");
  assert.ok(
    report.recall_at5 >= floors.eval.recall_at5,
    `recall_at5 ${report.recall_at5.toFixed(3)} < floor ${floors.eval.recall_at5}`,
  );
});

test("a single weak word match no longer returns a hit", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("office note", { agent_id: "a1" });
  const deps = { append: ledger.append, now: () => NOW - 3_600_000 };

  await remember(
    db,
    { text: "The office has a new coffee machine", agent_id: "a1", source_event_ids: [src.event_id] },
    deps,
  );

  const hits = await recall(db, {
    text: "What is the Wi-Fi password for the Tokyo office?",
    agent_id: "a1",
    k: 5,
    now: NOW,
  });
  assert.equal(hits.length, 0);
});

test("a two-list hit still returns a memory", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("build log", { agent_id: "a1" });
  const deps = { append: ledger.append, now: () => NOW - 3_600_000 };
  await remember(db, { text: "Our organisation colour scheme is teal", agent_id: "a1", source_event_ids: [src.event_id] }, deps);
  await remember(db, { text: "The NAS is in rack two", agent_id: "a1", source_event_ids: [src.event_id] }, deps);
  const target = await remember(
    db,
    { text: "Build failed with error E_ZX4471 on the arm64 runner", agent_id: "a1", source_event_ids: [src.event_id] },
    deps,
  );

  const hits = await recall(db, { text: "error E_ZX4471", agent_id: "a1", k: 5, now: NOW });
  assert.ok(hits.length >= 1);
  assert.equal(hits[0]?.ref, target.item_id);
});

test("a strong vector hit (>= 0.35) still returns a memory", async (t) => {
  const strongText = "delta echo foxtrot";
  const weakText = "golf hotel india";
  const queryText = "alpha bravo ZX_9999";

  const stubEmbedder: Embedder = {
    id: "stub-abstain-v1",
    dim: 4,
    quantizer: "int8",
    async embed(texts: string[]): Promise<Float32Array[]> {
      return texts.map((text) => {
        if (text === queryText) return new Float32Array([1, 0, 0, 0]);
        if (text === strongText) return new Float32Array([0.8, 0.6, 0, 0]);
        if (text === weakText) return new Float32Array([0.25, Math.sqrt(1 - 0.25 * 0.25), 0, 0]);
        if (text.startsWith("filler item ")) return new Float32Array([0.32, Math.sqrt(1 - 0.32 * 0.32), 0, 0]);
        return new Float32Array([0, 0, 1, 0]);
      });
    },
  };

  const { db, ledger } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(stubEmbedder);
  await db.embeddings.whenIdle();

  const src = ledger.userMsg("vec seed", { agent_id: "a1" });
  const deps = { append: ledger.append, now: () => NOW - 3_600_000 };
  const strong = await remember(db, { text: strongText, agent_id: "a1", source_event_ids: [src.event_id] }, deps);
  // 7 filler items push weakText to rank 9 in the vector list (r/maxRrf = 61 / (3 * 69) = 0.295 < 0.30).
  for (let i = 0; i < 7; i++) {
    await remember(db, { text: `filler item ${i}`, agent_id: "a1", source_event_ids: [src.event_id] }, deps);
  }
  const weak = await remember(db, { text: weakText, agent_id: "a1", source_event_ids: [src.event_id] }, deps);
  await db.embeddings.catchUp();

  const hits = await recall(db, { text: queryText, agent_id: "a1", k: 20, now: NOW });
  assert.equal(hits.some((h) => h.ref === strong.item_id), true);
  assert.equal(hits.some((h) => h.ref === weak.item_id), false);
});

test("a date-window capsule hit is kept even below min_rel", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(new HashEmbedder());
  await db.embeddings.whenIdle();

  // Earliest capsule on 2026-11-17 ranks 9th in capsulesInWindow (ts DESC): r/maxRrf = 61 / (3 * 69) = 0.295 < 0.30.
  ledger.userMsg("initial session msg", { agent_id: "a1", session_id: "s-tue", ts: "2026-11-17T00:30:00.000Z" });
  ledger.push({
    kind: "capsule_created",
    agent_id: "a1",
    session_id: "s-tue",
    ts: "2026-11-17T01:00:00.000Z",
    payload: {
      capsule_id: "cap-tue",
      level: "segment",
      covers: [1, 1],
      text: "Summary: Aurora vacuum tuning benchmark",
      model: "m",
      prompt_version: 1,
    },
  });
  for (let i = 0; i < 8; i++) {
    ledger.push({
      kind: "capsule_created",
      agent_id: "a1",
      session_id: `s-tue-${i}`,
      ts: `2026-11-17T0${i + 2}:00:00.000Z`,
      payload: {
        capsule_id: `cap-fill-${i}`,
        level: "segment",
        covers: [1, 1],
        text: `Summary: routine check ${i}`,
        model: "m",
        prompt_version: 1,
      },
    });
  }
  await new Projector({ db, read: ledger.read }).sync();
  await db.embeddings.catchUp();

  const hits = await recall(db, {
    text: "What happened on Tuesday? E_ZX4471",
    agent_id: "a1",
    sources: ["item", "capsule"],
    max_capsules: 10,
    date_hint: { from: "2026-11-17", to: "2026-11-17" },
    k: 10,
    now: NOW,
  });
  assert.equal(hits.some((h) => h.ref === "cap-tue"), true);
});
