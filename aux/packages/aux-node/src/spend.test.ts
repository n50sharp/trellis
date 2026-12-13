import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { CoreClient, type LedgerEvent } from "@trellis/aux-sdk";
import { openNodeDb } from "@trellis/memory";
import { BUS_EXTENSION_METHODS } from "./agents.ts";
import { NODE_DB } from "./memory.ts";
import { aggregateSpend, exportSpendCsv, formatCostTotal, readSpendReport, spendReportHandler } from "./spend.ts";
import { startFakeCore } from "./testutil.ts";

function makeEvent(seq: number, kind: string, ts: string, agent_id: string, payload: Record<string, unknown>, turn_id: string | null = null): LedgerEvent {
  return {
    seq,
    event_id: `ev-${seq}`,
    node_id: "n-test",
    ts,
    agent_id,
    session_id: "s-1",
    turn_id,
    kind,
    principal: `agent:${agent_id}`,
    sensitivity: "internal",
    payload,
    payload_hash: "",
    prev_hash: "",
    hash: "",
  };
}

test("BUS_EXTENSION_METHODS lists spend.report", () => {
  assert.ok((BUS_EXTENSION_METHODS as readonly string[]).includes("spend.report"));
});

test("aggregateSpend sums priced, unpriced and background usage by agent, mission and lane", () => {
  const now = () => Date.parse("2026-12-10T12:00:00.000Z");
  const events: LedgerEvent[] = [
    makeEvent(1, "usage", "2026-12-10T01:00:00.000Z", "overlord", { provider: "anthropic", model: "claude", lane: "main", input: 1000, output: 200, cache_read: 0, cache_write: 0, cost: 0.015, billed: true }, "t1"),
    makeEvent(2, "usage", "2026-12-10T02:00:00.000Z", "overlord", { provider: "nous", model: "free-local", lane: "compaction", input: 500, output: 100, cache_read: 0, cache_write: 0, unpriced: true, billed: true }, "t2"),
    makeEvent(3, "usage", "2026-12-09T10:00:00.000Z", "coder", { provider: "openai", model: "gpt-4.1", lane: "main", input: 2000, output: 400, cache_read: 0, cache_write: 0, cost: 0.025, billed: true }, "t3"),
    makeEvent(4, "bg_job_run", "2026-12-10T03:00:00.000Z", "background", { job_id: "curator:1", status: "done", attempt: 1, model_calls: 2, cost_usd: 0.005 }),
    // Outside 2-day window (days=2 covers 2026-12-09 and 2026-12-10)
    makeEvent(5, "usage", "2026-12-01T01:00:00.000Z", "coder", { provider: "openai", model: "gpt-4.1", lane: "main", input: 9999, output: 9999, cache_read: 0, cache_write: 0, cost: 9.99, billed: true }, "t0"),
  ];
  const outcomes = [
    { turn_id: "t1", mission_id: "m-alpha", agent_id: "overlord", tokens_in: 1000, tokens_out: 200, cost_usd: 0.015, ts: "2026-12-10T01:00:00.000Z" },
    { turn_id: "t2", mission_id: "m-alpha", agent_id: "overlord", tokens_in: 500, tokens_out: 100, cost_usd: 0, ts: "2026-12-10T02:00:00.000Z" },
    { turn_id: "t3", mission_id: null, agent_id: "coder", tokens_in: 2000, tokens_out: 400, cost_usd: 0.025, ts: "2026-12-09T10:00:00.000Z" },
  ];

  const byAgent = aggregateSpend(events, outcomes, { by: "agent", days: 2, now });
  assert.equal(byAgent.totals.calls, 5);
  assert.equal(byAgent.totals.unpriced_calls, 1);
  assert.equal(byAgent.totals.cost_usd, 0.045);
  assert.equal(byAgent.total_text, "$0.0450 + 1 unpriced calls");
  const overlordRow = byAgent.rows.find((r) => r.date === "2026-12-10" && r.agent === "overlord")!;
  assert.equal(overlordRow.calls, 2);
  assert.equal(overlordRow.tokens_in, 1500);
  assert.equal(overlordRow.tokens_out, 300);
  assert.equal(overlordRow.cost_usd, 0.015);
  assert.equal(overlordRow.unpriced_calls, 1);

  const byMission = aggregateSpend(events, outcomes, { by: "mission", days: 2, now });
  const alphaRow = byMission.rows.find((r) => r.date === "2026-12-10" && r.mission === "m-alpha")!;
  assert.equal(alphaRow.calls, 2);
  assert.equal(alphaRow.cost_usd, 0.015);
  assert.equal(alphaRow.unpriced_calls, 1);
  const unattrRow = byMission.rows.find((r) => r.date === "2026-12-09" && r.mission === "unattributed")!;
  assert.equal(unattrRow.cost_usd, 0.025);

  const byLane = aggregateSpend(events, outcomes, { by: "lane", days: 2, now });
  const curationRow = byLane.rows.find((r) => r.date === "2026-12-10" && r.lane === "curation")!;
  assert.equal(curationRow.calls, 2);
  assert.equal(curationRow.cost_usd, 0.005);
  const compactionRow = byLane.rows.find((r) => r.date === "2026-12-10" && r.lane === "compaction")!;
  assert.equal(compactionRow.unpriced_calls, 1);
  assert.equal(compactionRow.cost_usd, 0);

  const csv = exportSpendCsv(byAgent);
  const lines = csv.trimEnd().split("\n");
  assert.equal(lines[0], "date,agent,mission,lane,calls,tokens_in,tokens_out,cost_usd,unpriced_calls");
  assert.equal(lines.length, byAgent.rows.length + 1);
});

test("aggregateSpend dedupes background jobs that emit both usage (with job_id) and bg_job_run", () => {
  const now = () => Date.parse("2026-12-10T12:00:00.000Z");
  const events: LedgerEvent[] = [
    // Job curator:2 emits 2 usage events (1 priced, 1 unpriced) AND a bg_job_run summary event.
    makeEvent(1, "usage", "2026-12-10T04:00:00.000Z", "background", { provider: "anthropic", model: "claude", lane: "curation", job_id: "curator:2", input: 300, output: 50, cache_read: 0, cache_write: 0, cost: 0.008, billed: true }),
    makeEvent(2, "usage", "2026-12-10T04:00:05.000Z", "background", { provider: "nous", model: "free-local", lane: "curation", job_id: "curator:2", input: 100, output: 20, cache_read: 0, cache_write: 0, unpriced: true, billed: true }),
    makeEvent(3, "bg_job_run", "2026-12-10T04:00:10.000Z", "background", { job_id: "curator:2", kind: "curate", status: "done", attempt: 1, model_calls: 2, cost_usd: 0.008 }),
  ];

  const byAgent = aggregateSpend(events, [], { by: "agent", days: 2, now });
  assert.equal(byAgent.rows.length, 1);
  assert.equal(byAgent.rows[0]!.agent, "background");
  assert.equal(byAgent.rows[0]!.calls, 2);
  assert.equal(byAgent.rows[0]!.tokens_in, 400);
  assert.equal(byAgent.rows[0]!.tokens_out, 70);
  assert.equal(byAgent.rows[0]!.cost_usd, 0.008);
  assert.equal(byAgent.rows[0]!.unpriced_calls, 1);

  const byLane = aggregateSpend(events, [], { by: "lane", days: 2, now });
  assert.equal(byLane.rows.length, 1);
  assert.equal(byLane.rows[0]!.lane, "curation");
  assert.equal(byLane.rows[0]!.calls, 2);
  assert.equal(byLane.rows[0]!.tokens_in, 400);
  assert.equal(byLane.rows[0]!.tokens_out, 70);
  assert.equal(byLane.rows[0]!.cost_usd, 0.008);
  assert.equal(byLane.rows[0]!.unpriced_calls, 1);
});

test("readSpendReport reads real node.db outcomes and core ledger events, and handler validates input", async () => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-spend-test-"));
  try {
    const db = openNodeDb(path.join(stateDir, NODE_DB), { vectors: false });
    db.stmt(
      "INSERT INTO outcomes(turn_id, session_id, agent_id, mission_id, task_id, goal, result, steps, tools_failed, tokens_in, tokens_out, cache_read, cache_write, cost_usd, cache_hit, recall_ids, skills_used, owner_signal, review, ms, event_id, seq, ts) " +
        "VALUES (?, ?, ?, ?, ?, '', 'end', 1, 0, ?, ?, 0, 0, ?, 0, '[]', '[]', 'none', NULL, 10, 'e1', 1, ?)",
    ).run("t1", "s1", "overlord", "mission-42", "task-1", 400, 100, 0.02, "2026-12-10T05:00:00.000Z");
    db.close();

    const core = await startFakeCore(stateDir);
    const coreClient = new CoreClient({ endpoint: core.endpoint });
    core.push({
      kind: "usage",
      ts: "2026-12-10T05:00:00.000Z",
      agent_id: "overlord",
      session_id: "s-1",
      payload: { provider: "anthropic", model: "claude", lane: "main", input: 400, output: 100, cache_read: 0, cache_write: 0, cost: 0.02, billed: true },
    });
    try {
      const report = await readSpendReport({ core: coreClient, stateDir, by: "mission", days: 7, now: () => Date.parse("2026-12-10T12:00:00.000Z") });
      assert.equal(report.rows.length, 1);
      assert.equal(report.rows[0]!.mission, "mission-42");
      assert.equal(report.rows[0]!.cost_usd, 0.02);

      const handler = spendReportHandler({ core: coreClient, stateDir });
      await assert.rejects(() => handler({ by: "bogus" }), /E_BAD_REQUEST|must be/);
      await assert.rejects(() => handler({ days: 0 }), /E_BAD_REQUEST|positive/);
      assert.equal(formatCostTotal(0, 0), "$0.0000");
      assert.equal(formatCostTotal(1.25, 3), "$1.2500 + 3 unpriced calls");
    } finally {
      await coreClient.close();
      await core.close();
    }
  } finally {
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});
