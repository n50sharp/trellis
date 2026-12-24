import assert from "node:assert/strict";
import test from "node:test";
import { ChangeStore, type ChangeRecord } from "./store.ts";

const rec = (id: string, mission_id?: string): ChangeRecord => ({
  proposal_id: id, minion: "m.example.test", tier: "T1", kind: "skill", name: "n", files: [{ path: "skills/n/SKILL.md", content: "c" }],
  diff: "", rationale: "r", summary: { files: 1, added: 0, removed: 0 }, gate: { result: "pass", checks: [] }, state: "pending",
  requested_at: "2026-11-25T00:00:00Z", ...(mission_id ? { mission_id } : {}),
});

test("insert, get, list by mission and state, decide", () => {
  const s = new ChangeStore(":memory:");
  s.insert(rec("a", "m1"));
  s.insert(rec("b", "m2"));
  assert.equal(s.get("a")?.mission_id, "m1");
  assert.deepEqual(s.list({ mission_id: "m2" }).map((c) => c.proposal_id), ["b"]);
  s.decide("a", "approved", "human:ana", undefined, "2026-11-25T01:00:00Z");
  assert.deepEqual(s.list({ state: "pending" }).map((c) => c.proposal_id), ["b"]);
  assert.equal(s.get("a")?.decided_by, "human:ana");
});
