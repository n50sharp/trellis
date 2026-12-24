import { test } from "node:test";
import assert from "node:assert/strict";
import { createSpans, SEMCONV_VERSION } from "./spans.ts";
import { metrics } from "./metrics.ts";

const versionsOf = (node: string) => ({
  core: node === "minion-1" ? "0.2.1" : "0.2.0",
  aux: node === "minion-1" ? "0.2.2" : "0.2.0",
});

test("usage and tool_call/tool_result pair produce invoke_agent, chat, and execute_tool spans with ids and versions", () => {
  let now = new Date("2026-11-25T10:05:00.000Z");
  const spans = createSpans({ versionsOf, keepH: 24, now: () => now });

  spans.project({
    seq: 1,
    event_id: "ev-usage-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:00.000Z",
    kind: "usage",
    turn_id: "turn-1",
    session_id: "sess-1",
    agent_id: "agent-a",
    payload: { provider: "anthropic", model: "claude-sonnet-4", lane: "default", input: 120, output: 45 },
  });

  spans.project({
    seq: 2,
    event_id: "ev-tc-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:01.000Z",
    kind: "tool_call",
    turn_id: "turn-1",
    session_id: "sess-1",
    agent_id: "agent-a",
    payload: { tool_call_id: "call-1", tool: "fs.read", args: { path: "/etc/hosts" } },
  });

  spans.project({
    seq: 3,
    event_id: "ev-tr-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:01.250Z",
    kind: "tool_result",
    turn_id: "turn-1",
    session_id: "sess-1",
    agent_id: "agent-a",
    payload: { tool_call_id: "call-1", ok: true, truncated: false, duration_ms: 250, content: "ok" },
  });

  spans.project({
    seq: 4,
    event_id: "ev-cmp-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:02.000Z",
    kind: "compaction",
    turn_id: "turn-1",
    session_id: "sess-1",
    payload: { covers: ["e1", "e2"], capsule_id: "cap-1", trigger: "auto", tokens_before: 8000, tokens_after: 1200, coverage_ok: true },
  });

  spans.project({
    seq: 5,
    event_id: "ev-rel-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:03.000Z",
    kind: "release.activated",
    payload: { slot: "b", version: "0.2.2", bundle_hash: "sha256:" + "a".repeat(64), probation_until: "2026-11-25T10:10:00.000Z" },
  });

  const { spans: out, dropped } = spans.query({ node: "minion-1" });
  assert.equal(dropped, 0);
  assert.equal(out.length, 5);

  const turnSpan = out.find((s) => s.attributes["gen_ai.operation.name"] === "invoke_agent");
  const chatSpan = out.find((s) => s.attributes["gen_ai.operation.name"] === "chat");
  const toolSpan = out.find((s) => s.attributes["gen_ai.operation.name"] === "execute_tool");
  const compSpan = out.find((s) => s.attributes["gen_ai.operation.name"] === "compaction");
  const relSpan = out.find((s) => s.attributes["trellis.release.kind"] === "release.activated");

  assert.ok(turnSpan && chatSpan && toolSpan && compSpan && relSpan);
  assert.equal(chatSpan.parent_span_id, turnSpan.span_id);
  assert.equal(toolSpan.parent_span_id, turnSpan.span_id);
  assert.equal(chatSpan.trace_id, turnSpan.trace_id);

  assert.equal(chatSpan.attributes["gen_ai.provider.name"], "anthropic");
  assert.equal(chatSpan.attributes["gen_ai.request.model"], "claude-sonnet-4");
  assert.equal(chatSpan.attributes["gen_ai.usage.input_tokens"], 120);
  assert.equal(chatSpan.attributes["gen_ai.usage.output_tokens"], 45);

  assert.equal(toolSpan.attributes["gen_ai.tool.name"], "fs.read");
  assert.equal(toolSpan.attributes["gen_ai.tool.call.id"], "call-1");
  assert.equal(toolSpan.attributes["trellis.tool.duration_ms"], 250);
  assert.equal(toolSpan.attributes["trellis.tool.ok"], true);
  assert.equal(toolSpan.start, "2026-11-25T10:00:01.000Z");
  assert.equal(toolSpan.end, "2026-11-25T10:00:01.250Z");

  for (const s of out) {
    assert.equal(s.attributes["trellis.node.id"], "minion-1");
    assert.equal(s.attributes["trellis.core.version"], "0.2.1");
    assert.equal(s.attributes["trellis.aux.version"], "0.2.2");
    assert.equal(s.attributes["trellis.semconv.version"], SEMCONV_VERSION);
    assert.ok(s.attributes["trellis.ledger.event_id"]);
    assert.ok(typeof s.attributes["trellis.ledger.seq"] === "number");
  }
});

test("secret text in source event payload never appears in projected spans JSON", () => {
  const spans = createSpans({ versionsOf, keepH: 24, now: () => new Date("2026-11-25T10:05:00.000Z") });
  const secret = "TOP_SECRET_API_KEY_XYZ_999";

  spans.project({
    seq: 1,
    event_id: "ev-sec-1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:00.000Z",
    kind: "user_msg",
    turn_id: "turn-sec",
    session_id: "sess-sec",
    payload: { content: [{ type: "text", text: secret }], model: "m1" },
  });
  spans.project({
    seq: 2,
    event_id: "ev-sec-2",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:01.000Z",
    kind: "tool_call",
    turn_id: "turn-sec",
    session_id: "sess-sec",
    payload: { tool_call_id: "call-sec", tool: "http.get", args: { token: secret } },
  });
  spans.project({
    seq: 3,
    event_id: "ev-sec-3",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:01.100Z",
    kind: "tool_result",
    turn_id: "turn-sec",
    session_id: "sess-sec",
    payload: { tool_call_id: "call-sec", ok: true, truncated: false, duration_ms: 100, content: secret },
  });

  const json = JSON.stringify(spans.query({}));
  assert.equal(json.includes(secret), false);
});

test("late events fill a gap in chronological order and keepH drops oldest with dropped counter", () => {
  let now = new Date("2026-11-25T12:00:00.000Z");
  const spans = createSpans({ versionsOf, keepH: 2, now: () => now });

  // Event at 11:30 arrives first, then late event at 11:00 arrives after reconnect
  spans.project({
    seq: 10,
    event_id: "ev-late-2",
    node_id: "minion-1",
    ts: "2026-11-25T11:30:00.000Z",
    kind: "usage",
    turn_id: "turn-gap",
    session_id: "sess-gap",
    payload: { provider: "openai", model: "gpt-5", lane: "default", input: 10, output: 5 },
  });
  spans.project({
    seq: 8,
    event_id: "ev-late-1",
    node_id: "minion-1",
    ts: "2026-11-25T11:00:00.000Z",
    kind: "usage",
    turn_id: "turn-gap",
    session_id: "sess-gap",
    payload: { provider: "openai", model: "gpt-5", lane: "default", input: 20, output: 10 },
  });

  const filled = spans.query({ node: "minion-1" }).spans;
  const chats = filled.filter((s) => s.attributes["gen_ai.operation.name"] === "chat");
  assert.equal(chats.length, 2);
  assert.equal(chats[0]!.attributes["trellis.ledger.event_id"], "ev-late-1");
  assert.equal(chats[1]!.attributes["trellis.ledger.event_id"], "ev-late-2");

  // Advance clock so 11:00 span is older than 2 hours (now = 13:15 -> cutoff 11:15)
  now = new Date("2026-11-25T13:15:00.000Z");
  const afterDrop = spans.query({ node: "minion-1" });
  assert.equal(afterDrop.dropped, 1);
  assert.equal(afterDrop.spans.some((s) => s.attributes["trellis.ledger.event_id"] === "ev-late-1"), false);
  assert.equal(afterDrop.spans.some((s) => s.attributes["trellis.ledger.event_id"] === "ev-late-2"), true);
});

test("metrics aggregates per-node counts, p50 tool ms, and lag_events", () => {
  const spans = createSpans({ versionsOf, keepH: 24, now: () => new Date("2026-11-25T10:05:00.000Z") });
  spans.project({
    seq: 1,
    event_id: "m-u1",
    node_id: "minion-1",
    ts: "2026-11-25T10:00:00.000Z",
    kind: "usage",
    turn_id: "t1",
    session_id: "s1",
    payload: { provider: "anthropic", model: "claude", lane: "default", input: 100, output: 50 },
  });
  for (const [i, dur, ok] of [[1, 100, true], [2, 300, false], [3, 200, true]] as const) {
    spans.project({
      seq: i * 2,
      event_id: `m-tc-${i}`,
      node_id: "minion-1",
      ts: `2026-11-25T10:00:0${i}.000Z`,
      kind: "tool_call",
      turn_id: "t1",
      session_id: "s1",
      payload: { tool_call_id: `c${i}`, tool: "sh", args: {} },
    });
    spans.project({
      seq: i * 2 + 1,
      event_id: `m-tr-${i}`,
      node_id: "minion-1",
      ts: `2026-11-25T10:00:0${i}.100Z`,
      kind: "tool_result",
      turn_id: "t1",
      session_id: "s1",
      payload: { tool_call_id: `c${i}`, ok, truncated: false, duration_ms: dur },
    });
  }

  const res = metrics({
    spans,
    fleetStatus: {
      node_id: "overlord-1",
      outbox_depth: 0,
      nodes: [{ node_id: "minion-1" }],
      health: [{ node_id: "minion-1", info: { core_version: "0.2.1", aux_version: "0.2.2", outbox_depth: 7 } }],
    },
  });

  const m1 = res.nodes.find((n) => n.node === "minion-1");
  assert.ok(m1);
  assert.equal(m1.turns, 1);
  assert.equal(m1.model_calls, 1);
  assert.equal(m1.input_tokens, 100);
  assert.equal(m1.output_tokens, 50);
  assert.equal(m1.tool_calls, 3);
  assert.equal(m1.tool_errors, 1);
  assert.equal(m1.p50_tool_ms, 200);
  assert.equal(m1.lag_events, 7);
});
