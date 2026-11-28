import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createToolFeed, redactText, redactValue, summarizeArgs, type LedgerLike } from "./toolfeed.ts";
import { createTerminal } from "./service.ts";
import { handleTerminal } from "./api.ts";

const call = (seq: number, id: string, tool: string, args: unknown, turn = "t1"): LedgerLike => ({ seq, kind: "tool_call", agent_id: "worker", session_id: "mission-m1", turn_id: turn, ts: "2026-11-28T10:00:00.000Z", payload: { tool_call_id: id, tool, args } });
const result = (seq: number, id: string, ok: boolean, text: string): LedgerLike => ({ seq, kind: "tool_result", agent_id: "worker", session_id: "mission-m1", turn_id: "t1", payload: { tool_call_id: id, ok, content: [{ type: "text", text }], duration_ms: 12 } });

test("a tool_call event appears as a line and a tool_result updates its status", () => {
  const seen: string[] = [];
  const feed = createToolFeed({ node: () => "node-1", emit: (e) => seen.push(`${e.request_id}:${e.state}`) });
  feed.ingest(call(1, "c1", "bash", { command: "ls -la /tmp" }));
  let rows = feed.list();
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.tool, rows[0]!.agent, rows[0]!.node, rows[0]!.args_summary, rows[0]!.state], ["bash", "worker", "node-1", "ls -la /tmp", "running"]);
  feed.ingest(result(2, "c1", true, "total 0\nfile"));
  rows = feed.list();
  assert.equal(rows[0]!.state, "ok");
  assert.equal(rows[0]!.excerpt, "total 0 file");
  assert.equal(rows[0]!.result, "total 0\nfile");
  feed.ingest(call(3, "c2", "read", { path: "/x" }));
  feed.ingest(result(4, "c2", false, "ENOENT"));
  assert.equal(feed.list()[1]!.state, "failed");
  assert.deepEqual(seen, ["c1:running", "c1:ok", "c2:running", "c2:failed"]);
});

test("redaction: secret keys, tokens and passwords never reach a row", () => {
  const feed = createToolFeed();
  feed.ingest(call(1, "c1", "http", { url: "https://u:hunter2@h.example/x", headers: { Authorization: "Bearer abcdefghijklmnop" }, api_key: "sk-live-1234567890" }));
  feed.ingest(call(2, "c2", "bash", { command: "curl -H 'Authorization: Bearer abcdefghijklmnop' --token zzzzzzzz https://h && export PASSWORD=hunter2" }));
  feed.ingest(result(3, "c2", true, "ok TOKEN=abc123def and ghp_abcdefghijklmnopqrstuv"));
  const all = JSON.stringify(feed.list());
  for (const bad of ["hunter2", "abcdefghijklmnop", "sk-live-1234567890", "zzzzzzzz", "abc123def", "ghp_abcdefghijkl"]) assert.ok(!all.includes(bad), `leaked ${bad}`);
  assert.ok(all.includes("[redacted]"));
  assert.equal(redactText("nothing secret here"), "nothing secret here");
  assert.deepEqual(redactValue({ a: 1, password: "x", n: { token: "y", ok: "fine" } }), { a: 1, password: "[redacted]", n: { token: "[redacted]", ok: "fine" } });
  assert.ok(summarizeArgs({ x: "y".repeat(500) }).length <= 140);
});

test("a call that waits for the owner's OK shows waiting, decide() resolves the same approval, deny ends it", async () => {
  const decided: Array<[string, string]> = [];
  const feed = createToolFeed({ decide: async (id, d) => void decided.push([id, d]) });
  feed.ingest(call(1, "c1", "bash", { command: "rm -rf build" }));
  feed.ingest({ seq: 2, kind: "approval_requested", session_id: "mission-m1", turn_id: "t1", payload: { request_id: "ap-1" } });
  assert.equal(feed.list()[0]!.state, "waiting");
  assert.equal(feed.list()[0]!.approval_id, "ap-1");
  assert.deepEqual(await feed.decide("c1", "approve"), { call_id: "c1", state: "running" });
  assert.deepEqual(decided, [["ap-1", "approve"]]);
  await assert.rejects(() => feed.decide("c1", "approve"), /not waiting/);
  feed.ingest(result(3, "c1", true, "done"));
  feed.ingest(call(4, "c2", "bash", { command: "reboot" }, "t2"));
  feed.ingest({ seq: 5, kind: "approval_requested", session_id: "mission-m1", turn_id: "t2", payload: { request_id: "ap-2" } });
  assert.equal((await feed.decide("c2", "deny")).state, "denied");
  feed.ingest(result(6, "c2", false, "denied"));
  assert.equal(feed.list()[1]!.state, "denied");
  feed.ingest(call(7, "c3", "bash", { command: "x" }, "t3"));
  feed.ingest({ seq: 8, kind: "approval_requested", session_id: "mission-m1", turn_id: "t3", payload: { request_id: "ap-3" } });
  feed.ingest({ seq: 9, kind: "approval_decided", payload: { request_id: "ap-3", decision: "deny" } });
  assert.equal(feed.list()[2]!.state, "denied");
});

test("refresh reads the ledger from the cursor and only asks for tool and approval kinds", async () => {
  const log: LedgerLike[] = [call(1, "c1", "bash", { command: "a" }), result(2, "c1", true, "x")];
  const asks: number[] = [];
  const feed = createToolFeed({ read: async (p) => { asks.push(p.from_seq); assert.ok(p.filter.kinds.includes("tool_call")); return { events: log.filter((e) => e.seq! >= p.from_seq) }; } });
  assert.equal(await feed.refresh(), true);
  log.push(call(3, "c2", "bash", { command: "b" }));
  assert.equal(await feed.refresh(), true);
  assert.equal(await feed.refresh(), false);
  assert.deepEqual(asks, [1, 3, 4]);
  assert.deepEqual(feed.list({ after: "c1" }).map((r) => r.call_id), ["c2"]);
  assert.equal(feed.list({ mission: "nope" }).length, 0);
});

test("HTTP: GET /terminal/calls lists, POST /terminal/calls/<id>/decide resolves the approval", async () => {
  const decided: Array<[string, string]> = [];
  const feed = createToolFeed({ decide: async (id, d) => void decided.push([id, d]) });
  feed.ingest(call(1, "c1", "bash", { command: "ls" }));
  feed.ingest({ seq: 2, kind: "approval_requested", turn_id: "t1", payload: { request_id: "ap-1" } });
  const terminal = createTerminal({ append: async () => [], sendRun: async () => {} });
  const srv = http.createServer((req, res) => { void handleTerminal({ terminal, feed }, req, res).then((h) => { if (!h) { res.writeHead(404); res.end(); } }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/terminal`;
  const H = { "content-type": "application/json", "trellis-login": "owner" };
  try {
    assert.equal((await fetch(`${base}/calls`)).status, 401);
    const l = (await (await fetch(`${base}/calls`, { headers: H })).json()) as any;
    assert.equal(l.calls[0].state, "waiting");
    const d = (await (await fetch(`${base}/calls/c1/decide`, { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) })).json()) as any;
    assert.equal(d.state, "running");
    assert.deepEqual(decided, [["ap-1", "approve"]]);
    assert.equal((await fetch(`${base}/calls/c1/decide`, { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) })).status, 409);
    assert.equal((await fetch(`${base}/calls/zz/decide`, { method: "POST", headers: H, body: JSON.stringify({ decision: "deny" }) })).status, 404);
    // the old owner-typed routes still answer
    assert.equal(((await (await fetch(base, { headers: H })).json()) as any).rows.length, 0);
  } finally {
    srv.close();
  }
});

test("mission filter: session substring, payload mission_id, and the missionOf hook all select a call", () => {
  const feed = createToolFeed({ missionOf: (s) => (s === "uuid-b" ? "m2" : undefined) });
  feed.ingest({ seq: 1, kind: "tool_call", agent_id: "w", session_id: "uuid-a", turn_id: "t", payload: { tool_call_id: "a", tool: "bash", args: {}, mission_id: "m1" } });
  feed.ingest({ seq: 2, kind: "tool_call", agent_id: "w", session_id: "uuid-b", turn_id: "t", payload: { tool_call_id: "b", tool: "bash", args: {} } });
  feed.ingest({ seq: 3, kind: "tool_call", agent_id: "w", session_id: "assist-operate-m3", turn_id: "t", payload: { tool_call_id: "c", tool: "bash", args: {} } });
  assert.deepEqual(feed.list({ mission: "m1" }).map((r) => r.call_id), ["a"]);
  assert.deepEqual(feed.list({ mission: "m2" }).map((r) => r.call_id), ["b"]);
  assert.deepEqual(feed.list({ mission: "m3" }).map((r) => r.call_id), ["c"]);
});

import { observeMissionSessions } from "./sessions.ts";
import { createContextMeter } from "../web/context_meter.ts";

test("R38 rework: a mission task turn (generated session id, no mission on its tool_call) is scoped through the meter's context_usage", () => {
  const meter = createContextMeter();
  const feed = createToolFeed({ missionOf: observeMissionSessions(meter), node: () => "n1" });
  feed.ingest({ seq: 1, kind: "tool_call", agent_id: "worker", session_id: "0193-uuid-task", turn_id: "t1", payload: { tool_call_id: "c1", tool: "bash", args: { command: "ls" } } } as never);
  feed.ingest({ seq: 2, kind: "tool_call", agent_id: "worker", session_id: "0193-uuid-other", turn_id: "t2", payload: { tool_call_id: "c2", tool: "bash", args: { command: "pwd" } } } as never);
  assert.equal(feed.list({ mission: "m-7" }).length, 0, "nothing known yet");
  meter.feed({ agent: "worker", session_id: "0193-uuid-task", type: "context_usage", data: { used: 1, budget: 2, window: 3, model: "x", mission_id: "m-7" } });
  assert.deepEqual(feed.list({ mission: "m-7" }).map((r) => r.call_id), ["c1"]);
  assert.equal(feed.list({ mission: "m-8" }).length, 0);
  assert.equal(feed.list().length, 2, "unscoped still lists every call of the machine");
});
