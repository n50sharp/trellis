import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { createSpans } from "./spans.ts";
import { handleTraces } from "./api.ts";

test("GET /mission/api/traces, /traces/otlp, and /metrics serve expected shapes", async (t) => {
  const spans = createSpans({
    versionsOf: () => ({ core: "0.2.0", aux: "0.2.0" }),
    keepH: 24,
    now: () => new Date("2026-11-25T10:05:00.000Z"),
  });
  spans.project({
    seq: 1,
    event_id: "ev-api-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:00.000Z",
    kind: "usage",
    turn_id: "turn-1",
    session_id: "sess-1",
    payload: { provider: "anthropic", model: "claude-sonnet-4", lane: "default", input: 10, output: 5 },
  });

  const deps = {
    spans,
    fleetStatus: async () => ({
      node_id: "overlord-1",
      outbox_depth: 0,
      nodes: [{ node_id: "minion-1" }],
      health: [{ node_id: "minion-1", info: { core_version: "0.2.0", aux_version: "0.2.0", outbox_depth: 2 } }],
    }),
  };

  const server = http.createServer(async (req, res) => {
    const handled = await handleTraces(deps, req, res);
    if (!handled) {
      res.writeHead(404);
      res.end("not found");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());

  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  const base = `http://127.0.0.1:${addr.port}`;

  const tracesRes = await fetch(`${base}/mission/api/traces?node=minion-1`);
  assert.equal(tracesRes.status, 200);
  const tracesBody = await tracesRes.json() as { spans: unknown[]; dropped: number };
  assert.equal(tracesBody.spans.length, 2);
  assert.equal(tracesBody.dropped, 0);

  const otlpRes = await fetch(`${base}/mission/api/traces/otlp?node=minion-1`);
  assert.equal(otlpRes.status, 200);
  const otlpBody = await otlpRes.json() as { resourceSpans: unknown[] };
  assert.equal(otlpBody.resourceSpans.length, 1);

  const metricsRes = await fetch(`${base}/mission/api/metrics`);
  assert.equal(metricsRes.status, 200);
  const metricsBody = await metricsRes.json() as { nodes: Array<{ node: string; lag_events: number }> };
  const m1 = metricsBody.nodes.find((n) => n.node === "minion-1");
  assert.ok(m1);
  assert.equal(m1.lag_events, 2);

  const otherRes = await fetch(`${base}/mission/api/other`);
  assert.equal(otherRes.status, 404);
});
