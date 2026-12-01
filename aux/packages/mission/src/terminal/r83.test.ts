// R83 (v0.11.2): the Terminal Clear button remembers the newest call id; the server list already answers ?after=<id>, so a
// reload after Clear gets only newer calls. Nothing is deleted: the full list is still there without ?after.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createToolFeed } from "./toolfeed.ts";

test("after a clear point only newer calls come back; the ledger-side list keeps all of them", () => {
  const feed = createToolFeed({ node: () => "node-1" });
  for (let i = 1; i <= 250; i++) {
    feed.ingest({ seq: i, kind: "tool_call", agent_id: "worker", session_id: "mission-m1", turn_id: `t${i}`, ts: "2026-12-01T10:00:00.000Z", payload: { tool_call_id: `c${i}`, tool: "bash", args: { command: `echo ${i}` } } });
  }
  assert.equal(feed.list({ lite: true }).length, 200, "the server list keeps the newest 200");
  const newer = feed.list({ after: "c250", lite: true });
  assert.equal(newer.length, 0);
  feed.ingest({ seq: 251, kind: "tool_call", agent_id: "worker", session_id: "mission-m1", turn_id: "t251", ts: "2026-12-01T10:01:00.000Z", payload: { tool_call_id: "c251", tool: "bash", args: { command: "echo 251" } } });
  assert.deepEqual(feed.list({ after: "c250", lite: true }).map((r) => r.call_id), ["c251"]);
  assert.equal(feed.list({ lite: true }).length, 200);
  assert.equal(feed.list({ lite: true })[199]!.call_id, "c251", "Clear deletes nothing on the server: the full list is still there without ?after");
});
