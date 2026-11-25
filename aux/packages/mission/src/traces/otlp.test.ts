import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpans } from "./spans.ts";
import { createPusher, toOtlpJson } from "./otlp.ts";

test("toOtlpJson produces OTLP/JSON ExportTraceServiceRequest with resource attributes", () => {
  const spans = createSpans({
    versionsOf: () => ({ core: "0.2.0", aux: "0.2.0" }),
    keepH: 24,
    now: () => new Date("2026-11-25T10:05:00.000Z"),
  });
  spans.project({
    seq: 1,
    event_id: "ev-otlp-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:00.000Z",
    kind: "usage",
    turn_id: "turn-1",
    session_id: "sess-1",
    payload: { provider: "anthropic", model: "claude-sonnet-4", lane: "default", input: 50, output: 20 },
  });

  const otlp = toOtlpJson(spans.query({}).spans);
  assert.equal(otlp.resourceSpans.length, 1);
  const rs = otlp.resourceSpans[0]!;
  assert.deepEqual(rs.resource.attributes, [
    { key: "service.name", value: { stringValue: "trellis" } },
    { key: "trellis.node.id", value: { stringValue: "minion-1" } },
  ]);
  assert.equal(rs.scopeSpans.length, 1);
  assert.equal(rs.scopeSpans[0]!.spans.length, 2);
  const first = rs.scopeSpans[0]!.spans[0]!;
  assert.match(first.traceId, /^[0-9a-f]{32}$/);
  assert.match(first.spanId, /^[0-9a-f]{16}$/);
  assert.ok(BigInt(first.startTimeUnixNano) > 0n);
});

test("createPusher posts to <endpoint>/v1/traces only when endpoint is set", async () => {
  const spans = createSpans({
    versionsOf: () => ({ core: "0.2.0", aux: "0.2.0" }),
    keepH: 24,
    now: () => new Date("2026-11-25T10:05:00.000Z"),
  });
  spans.project({
    seq: 1,
    event_id: "ev-push-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:00.000Z",
    kind: "release.staged",
    payload: { slot: "b", version: "0.2.2", bundle_hash: "sha256:" + "b".repeat(64) },
  });

  const posted: Array<{ url: string; body: unknown }> = [];
  const post = async (url: string, body: unknown) => {
    posted.push({ url, body });
  };

  const disabled = createPusher({ endpoint: "", post, every_s: 30, spans });
  disabled.start();
  await disabled.flush();
  disabled.stop();
  assert.equal(posted.length, 0);

  const enabled = createPusher({ endpoint: "http://collector.example.test:4318/", post, every_s: 30, spans });
  await enabled.flush();
  assert.equal(posted.length, 1);
  assert.equal(posted[0]!.url, "http://collector.example.test:4318/v1/traces");

  // Second flush with no new spans does not post again
  await enabled.flush();
  assert.equal(posted.length, 1);
});
