import assert from "node:assert/strict";
import { test } from "node:test";
import { listChanges, type ChangeRow } from "./api.ts";

const row = (id: string, state: ChangeRow["state"], at: string, mission_id = "m1"): ChangeRow => ({
  proposal_id: id, mission_id, minion: "a", tier: "T1", what: `skill ${id}`, summary: { files: 1, added: 3, removed: 0 },
  gate: { result: "pass", checks: [] }, rationale: "r", state, requested_at: at,
});

test("handleChanges rows: pending default, all, mission filter, newest first", async () => {
  const deps = { list: () => [row("p1", "pending", "2026-01-01"), row("p2", "approved", "2026-01-02"), row("p3", "pending", "2026-01-03"), row("p4", "pending", "2026-01-04", "m2")] };
  assert.deepEqual((await listChanges(deps, { mission_id: "m1" })).changes.map((r) => r.proposal_id), ["p3", "p1"]);
  assert.deepEqual((await listChanges(deps, { mission_id: "m1", state: "all" })).changes.map((r) => r.proposal_id), ["p3", "p2", "p1"]);
});
