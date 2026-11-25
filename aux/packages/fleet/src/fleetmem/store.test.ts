import assert from "node:assert/strict";
import test from "node:test";
import { FleetMemoryStore } from "./store.ts";

const base = { kind: "lesson" as const, approved_by: "overlord", valid_from: "2026-11-25T00:00:00Z" };

test("versions increase across items and since() slices by version", () => {
  const s = new FleetMemoryStore(":memory:");
  assert.equal(s.nextVersion(), 1);
  const a = s.append({ ...base, item_id: "i1", text: "one", proposal_id: "p1" });
  const b = s.append({ ...base, item_id: "i2", text: "two", proposal_id: "p2" });
  const c = s.append({ ...base, item_id: "i3", kind: "skill", skill: { name: "x", files: [{ path: "a", content: "b" }] }, proposal_id: "p3" });
  assert.deepEqual([a.version, b.version, c.version], [1, 2, 3]);
  assert.equal(s.nextVersion(), 4);
  assert.deepEqual(s.since(0).map((i) => i.item_id), ["i1", "i2", "i3"]);
  assert.deepEqual(s.since(2).map((i) => i.item_id), ["i3"]);
  assert.equal(s.since(2)[0]?.skill?.name, "x");
  assert.deepEqual(s.since(1, 1).map((i) => i.item_id), ["i2"]);
  assert.equal(s.since(3).length, 0);
});

test("a superseded item is not live; items are never deleted", () => {
  const s = new FleetMemoryStore(":memory:");
  s.append({ ...base, item_id: "i1", text: "same", proposal_id: "p1" });
  assert.equal(s.findLiveByText("same")?.item_id, "i1");
  s.append({ ...base, item_id: "i2", text: "newer", proposal_id: "p2", supersedes: "i1" });
  assert.equal(s.findLiveByText("same"), undefined);
  assert.equal(s.since(0).length, 2);
});

test("proposal rows upsert", () => {
  const s = new FleetMemoryStore(":memory:");
  s.setProposal("p1", "pending");
  s.setProposal("p1", "rejected", "duplicate");
  assert.deepEqual(s.proposal("p1"), { proposal_id: "p1", state: "rejected", reason: "duplicate" });
});
