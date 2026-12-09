// C6 (M3a): multi-query RRF fusion, past episodes (capsules) with a cap and a date boost, confidence/importance on
// hits. docs/78-v110-design.md section 1 M3 points 1-3 (9 Dec: rules only, no model in the turn).
import assert from "node:assert/strict";
import { test } from "node:test";
import { FIXTURE_NOW, loadFixtureEvents, projectFixture } from "./eval.ts";
import { recall, RECALL_WEIGHTS } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, NOW } from "./testdata/helpers.ts";

async function fixtureDb(t: Parameters<typeof fixture>[0]) {
  const { db } = await fixture(t, { vectors: false });
  await projectFixture(db, await loadFixtureEvents());
  return db;
}

test("recall fuses queries by RRF: the expanded follow-up finds the item, the raw query's hits are not lost", async (t) => {
  const db = await fixtureDb(t);
  const raw = "Tell me that again";
  const expanded = "Look at the backup cron job for pg-analytics. Tell me that again";
  const base = { agent_id: "ops", k: 5, now: FIXTURE_NOW };
  const rawOnly = await recall(db, { ...base, text: raw });
  assert.ok(!rawOnly.some((h) => h.ref === "it-fu-02"), "the raw follow-up alone does not find the item");
  const fused = await recall(db, { ...base, text: raw, queries: [raw, expanded] });
  assert.ok(fused.some((h) => h.ref === "it-fu-02"), `expected it-fu-02 in ${fused.map((h) => h.ref).join(",")}`);
  // the raw query's best hit is still in the fused top k
  if (rawOnly.length > 0) assert.ok(fused.some((h) => h.ref === rawOnly[0]!.ref), "raw top hit lost");
  // a duplicate of the raw query changes nothing
  const dup = await recall(db, { ...base, text: raw, queries: [raw, raw] });
  assert.deepEqual(dup.map((h) => h.ref), rawOnly.map((h) => h.ref));
});

test("capsules: at most max_capsules in top k; a weak capsule match is left out of a non-temporal query", async (t) => {
  const db = await fixtureDb(t);
  const base = { agent_id: "overlord", k: 5, now: FIXTURE_NOW, sources: ["item", "capsule"] as Array<"item" | "capsule"> };
  const q = "Day summary of the failover drill, load test and architecture review";
  const one = await recall(db, { ...base, text: q, max_capsules: 1 });
  assert.equal(one.filter((h) => h.source === "capsule").length, 1, one.map((h) => h.ref).join(","));
  const two = await recall(db, { ...base, text: q, max_capsules: 2 });
  assert.equal(two.filter((h) => h.source === "capsule").length, 2, two.map((h) => h.ref).join(","));
  // no cap given: the old behaviour (every source counts the same)
  const all = await recall(db, { ...base, text: q });
  assert.ok(all.filter((h) => h.source === "capsule").length >= 2);

  // one shared word ("cluster") is not enough for a past episode on a non-temporal ask
  const weak = await recall(db, { ...base, text: "Which Kubernetes cluster runs the GraphQL federation?", max_capsules: 1 });
  assert.equal(weak.filter((h) => h.source === "capsule").length, 0, weak.map((h) => h.ref).join(","));
});

test("date_hint finds and boosts the capsule of that day, even when no word matches", async (t) => {
  const db = await fixtureDb(t);
  const base = { agent_id: "overlord", k: 5, now: FIXTURE_NOW, sources: ["item", "capsule"] as Array<"item" | "capsule">, max_capsules: 2 };
  // "on Tuesday" from Sunday 2026-11-22 -> 2026-11-17 (cap-day-5, written the next morning)
  const hits = await recall(db, { ...base, text: "What happened on Tuesday?", date_hint: { from: "2026-11-17", to: "2026-11-17" } });
  assert.equal(hits.find((h) => h.source === "capsule")?.ref, "cap-day-5", hits.map((h) => h.ref).join(","));
  // last week -> 2026-11-09..2026-11-15: cap-day-3 (11-10) and cap-day-4 (11-13)
  const week = await recall(db, { ...base, text: "What did we do last week?", date_hint: { from: "2026-11-09", to: "2026-11-15" } });
  const caps = week.filter((h) => h.source === "capsule").map((h) => h.ref).sort();
  assert.deepEqual(caps, ["cap-day-3", "cap-day-4"]);
  // a word match outside the window ranks below the in-window day
  const dec = await recall(db, {
    ...base,
    text: "What did we decide about the failover drill and the architecture review?",
    date_hint: { from: "2026-11-10", to: "2026-11-10" },
  });
  const decCaps = dec.filter((h) => h.source === "capsule").map((h) => h.ref);
  assert.equal(decCaps[0], "cap-day-3", decCaps.join(","));
  assert.ok(RECALL_WEIGHTS.date_boost > 0);
});

test("recall hits carry importance and confidence (confidence only when the item has one)", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("remember these", { agent_id: "a1" });
  const sure = await remember(
    db,
    { text: "The staging bastion host is bastion-stg-2", agent_id: "a1", source_event_ids: [src.event_id], confidence: 0.8, importance: 0.7 },
    { append: ledger.append, now: () => NOW - 3_600_000 },
  );
  const plain = await remember(
    db,
    { text: "The production bastion host is bastion-prd-1", agent_id: "a1", source_event_ids: [src.event_id] },
    { append: ledger.append, now: () => NOW - 3_600_000 },
  );
  const hits = await recall(db, { text: "bastion host", agent_id: "a1", k: 5, now: NOW });
  const a = hits.find((h) => h.ref === sure.item_id)!;
  const b = hits.find((h) => h.ref === plain.item_id)!;
  assert.equal(a.confidence, 0.8);
  assert.equal(a.importance, 0.7);
  assert.equal(b.confidence, undefined);
  assert.equal(b.importance, 0.5);
});
