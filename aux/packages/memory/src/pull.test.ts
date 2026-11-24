import { test } from "node:test";
import assert from "node:assert/strict";
import { createFleetPull, nodeDbFleetStore } from "./pull.ts";
import { recall, formatRecallLine } from "./recall.ts";
import { fixture, NOW } from "./testdata/helpers.ts";

test("pull is incremental, apply idempotent, unknown kinds routed, fleet items marked in recall", async (t) => {
  const { db } = await fixture(t, { vectors: false });
  const sent: any[] = [];
  const skills: string[] = [];
  const fp = createFleetPull({
    send: (m) => { sent.push(m); }, store: nodeDbFleetStore(db), handlers: { skill: (i) => { skills.push(i.item_id); } }, now: () => NOW,
  });
  await fp.pull();
  assert.equal(sent[0].payload.since_version, 0);
  const items = [
    { item_id: "f1", version: 1, kind: "lesson", text: "Always run migrations before deploy on example.test", proposal_id: "p1" },
    { item_id: "s1", version: 2, kind: "skill", skill: { name: "x", files: [] }, proposal_id: "p2" },
  ];
  assert.equal(await fp.apply({ version: 2, items }), 2);
  assert.equal(await fp.apply({ version: 2, items }), 1);
  await fp.pull();
  assert.equal(sent[1].payload.since_version, 2);
  assert.deepEqual(skills, ["s1", "s1"]);
  const n = (db.stmt("SELECT COUNT(*) AS n FROM memory_items WHERE item_id = 'f1'").get() as { n: number }).n;
  assert.equal(n, 1);
  const hits = await recall(db, { text: "migrations deploy", agent_id: "a1", scopes: ["fleet"], now: NOW });
  assert.equal(hits[0]!.from, "fleet");
  assert.ok(formatRecallLine(hits[0]!).startsWith("[fleet] "));
});
