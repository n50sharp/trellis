import { test } from "node:test";
import assert from "node:assert/strict";
import { createTerminal, type TerminalRunMsg } from "./service.ts";

function rig(over: Record<string, unknown> = {}) {
  let t = Date.parse("2026-11-25T10:00:00Z");
  const kinds: string[] = [];
  const events: any[] = [];
  const sent: Array<{ node: string; msg: TerminalRunMsg }> = [];
  const local: TerminalRunMsg[] = [];
  const emitted: string[] = [];
  const svc = createTerminal({
    append: async (evs) => { for (const e of evs) { kinds.push(e.kind); events.push(e); } return []; },
    sendRun: async (node, msg) => { sent.push({ node, msg }); },
    localRun: async (msg) => { local.push(msg); },
    selfNode: "overlord.example.test",
    isKnownNode: (n) => n === "m1.example.test",
    emit: (e) => emitted.push(e.state),
    now: () => new Date(t),
    ttlMs: 1000,
    ...over,
  });
  return { svc, kinds, events, sent, local, emitted, tick: (ms: number) => { t += ms; } };
}

test("three events in order, nothing sent before approval, one run on approve", async () => {
  const r = rig();
  const q = await r.svc.request({ node: "m1.example.test", command: "ls", by: "owner" });
  assert.equal(r.sent.length, 0);
  assert.deepEqual(r.kinds, ["terminal_requested"]);
  await r.svc.decide({ request_id: q.request_id, decision: "approve", by: "owner" });
  assert.deepEqual(r.kinds, ["terminal_requested", "terminal_decided"]);
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0]!.msg.approved_by, "human:owner");
  assert.equal(r.sent[0]!.msg.command, "ls");
  r.svc.onOut({ request_id: q.request_id, exit_code: 0, output: "a\n", decision: "allow" });
  const row = r.svc.list()[0]!;
  assert.equal(row.state, "done");
  assert.equal(row.output, "a\n");
  assert.deepEqual(r.emitted, ["awaiting_approval", "running", "done"]);
});

test("deny sends nothing; second approval and other login are E_CONFLICT", async () => {
  const r = rig();
  const q = await r.svc.request({ node: "m1.example.test", command: "ls", by: "owner" });
  await assert.rejects(r.svc.decide({ request_id: q.request_id, decision: "approve", by: "other" }), { code: "E_CONFLICT" });
  const d = await r.svc.decide({ request_id: q.request_id, decision: "deny", by: "owner" });
  assert.equal(d.state, "denied");
  assert.equal(r.sent.length, 0);
  await assert.rejects(r.svc.decide({ request_id: q.request_id, decision: "approve", by: "owner" }), { code: "E_CONFLICT" });
});

test("expiry after ttl appends expire and sends nothing", async () => {
  const r = rig();
  const q = await r.svc.request({ node: "m1.example.test", command: "ls", by: "owner" });
  r.tick(1500);
  await assert.rejects(r.svc.decide({ request_id: q.request_id, decision: "approve", by: "owner" }), { code: "E_CONFLICT" });
  assert.equal(r.events.at(-1).payload.decision, "expire");
  assert.equal(r.events.at(-1).payload.by, "overlord");
  assert.equal(r.svc.list()[0]!.state, "expired");
  assert.equal(r.sent.length, 0);
});

test("forbidden result shows as refused; output cut at 32 KiB", async () => {
  const r = rig();
  const a = await r.svc.request({ node: "m1.example.test", command: "rm x", by: "owner" });
  await r.svc.decide({ request_id: a.request_id, decision: "approve", by: "owner" });
  r.svc.onOut({ request_id: a.request_id, decision: "forbid", output: "" });
  assert.equal(r.svc.list()[0]!.state, "refused");
  const b = await r.svc.request({ node: "m1.example.test", command: "cat big", by: "owner" });
  await r.svc.decide({ request_id: b.request_id, decision: "approve", by: "owner" });
  r.svc.onOut({ request_id: b.request_id, exit_code: 0, output: "x".repeat(40000), decision: "allow" });
  const row = r.svc.list(a.request_id)[0]!;
  assert.equal(row.output!.length, 32768);
  assert.equal(row.truncated, true);
});

test("node must be known or the overlord itself; own node runs locally", async () => {
  const r = rig();
  await assert.rejects(r.svc.request({ node: "nope.example.test", command: "ls", by: "owner" }), { code: "E_NOT_FOUND" });
  const q = await r.svc.request({ node: "overlord.example.test", command: "ls", by: "owner" });
  await r.svc.decide({ request_id: q.request_id, decision: "approve", by: "owner" });
  assert.equal(r.local.length, 1);
  assert.equal(r.sent.length, 0);
});

test("failed append drops the command text from the row", async () => {
  const r = rig({ append: async () => { throw new Error("down"); } });
  await assert.rejects(r.svc.request({ node: "m1.example.test", command: "secret", by: "owner" }));
  assert.equal(r.svc.list()[0]!.command, "");
});
