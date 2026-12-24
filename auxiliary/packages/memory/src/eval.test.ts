import assert from "node:assert/strict";
import { test } from "node:test";
import { findExistingModelDir, MiniLmEmbedder } from "./index.ts";
import {
  formatMemEvalLine,
  loadEvalCases,
  loadFixtureEvents,
  loadFloors,
  projectFixture,
  runEval,
} from "./eval.ts";
import { fixture } from "./testdata/helpers.ts";

const EXPECTED_ABILITIES: Record<string, number> = {
  single_fact: 10,
  knowledge_update: 8,
  temporal: 8,
  follow_up: 6,
  unanswerable: 6,
  owner_profile: 4,
  skill_lookup: 4,
  deleted_or_edited: 4,
};

test("evalset: fixture + 50 cases load and runEval prints MEMEVAL in keyword mode", async (t) => {
  const events = await loadFixtureEvents();
  const cases = await loadEvalCases();
  assert.equal(cases.length, 50, "evalset must contain exactly 50 cases");

  const counts: Record<string, number> = {};
  for (const c of cases) counts[c.ability] = (counts[c.ability] ?? 0) + 1;
  assert.deepEqual(counts, EXPECTED_ABILITIES, "ability counts must match M6 table");

  const { db } = await fixture(t, { vectors: false });
  const applied = await projectFixture(db, events);
  assert.equal(applied, events.length);

  const report = await runEval(db, cases, { mode: "keyword" });
  console.log(formatMemEvalLine(report));
  for (const [ability, stats] of Object.entries(report.by_ability)) {
    console.log(
      `MEMEVAL ability=${ability} count=${stats.count} recall_at5=${stats.recall_at5.toFixed(3)} mrr=${stats.mrr.toFixed(3)}`,
    );
  }

  assert.equal(report.total_cases, 50);
  assert.ok(report.provenance.length >= 50);

  const floors = await loadFloors();
  if (floors?.eval) {
    if (typeof floors.eval.recall_at5 === "number") {
      assert.ok(report.recall_at5 >= floors.eval.recall_at5, `recall_at5 ${report.recall_at5} < floor ${floors.eval.recall_at5}`);
    }
    if (typeof floors.eval.mrr === "number") {
      assert.ok(report.mrr >= floors.eval.mrr, `mrr ${report.mrr} < floor ${floors.eval.mrr}`);
    }
    if (typeof floors.eval.stale_first_max === "number") {
      assert.ok(report.stale_first <= floors.eval.stale_first_max, `stale_first ${report.stale_first} > ceiling ${floors.eval.stale_first_max}`);
    }
    if (typeof floors.eval.abstain === "number") {
      assert.ok(report.abstain >= floors.eval.abstain, `abstain ${report.abstain} < floor ${floors.eval.abstain}`);
    }
    if (typeof floors.eval.injected_tokens_max === "number") {
      assert.ok(report.injected_tokens <= floors.eval.injected_tokens_max, `injected_tokens ${report.injected_tokens} > max ${floors.eval.injected_tokens_max}`);
    }
    if (typeof floors.eval.p95_ms_max === "number") {
      assert.ok(report.p95_ms <= floors.eval.p95_ms_max, `p95_ms ${report.p95_ms} > max ${floors.eval.p95_ms_max}`);
    }
  }
});

test("evalset: runEval prints MEMEVAL in minilm mode when vendored model is present", async (t) => {
  const modelDir = await findExistingModelDir();
  if (modelDir === null) {
    t.skip("vendored MiniLM model not present on this machine");
    return;
  }
  const events = await loadFixtureEvents();
  const cases = await loadEvalCases();
  const { db } = await fixture(t, { vectors: true });
  db.embeddings.setEmbedder(await MiniLmEmbedder.load({ modelDir }));
  await projectFixture(db, events);
  await db.embeddings.catchUp();

  const report = await runEval(db, cases, { mode: "minilm", modelDir });
  console.log(formatMemEvalLine(report, "minilm"));
  assert.equal(report.total_cases, 50);
});
