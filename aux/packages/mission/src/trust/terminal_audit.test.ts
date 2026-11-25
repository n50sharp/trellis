// T210: terminal_requested/decided/result join into one kind=terminal audit row (spec 015 scenario 6).
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleAudit } from "./audit.ts";

const ev = (seq: number, kind: string, payload: Record<string, unknown>, principal: string, extra: Record<string, unknown> = {}) =>
  ({ seq, node_id: "ov", ts: new Date(1e12 + seq * 1000).toISOString(), kind, principal, hash: `h${seq}`, imported: 0, payload, ...extra });

async function rows(events: unknown[], path = "/mission/api/m1/audit") {
  const deps = {
    query: async () => ({ events: (events as { imported?: number }[]).filter((e) => !e.imported) }),
    verify: async () => ({ ok: true }),
    read: async () => ({ events: (events as { imported?: number }[]).filter((e) => e.imported) }),
  };
  const srv = http.createServer((req, res) => void handleAudit(deps, req, res));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const r = await fetch(`http://127.0.0.1:${(srv.address() as { port: number }).port}${path}`);
  const body = await r.text();
  srv.close();
  return body;
}
const terminal = async (events: unknown[], path?: string) =>
  (JSON.parse(await rows(events, path)).rows as Record<string, unknown>[]).filter((r) => r.kind === "terminal");

test("three events join into one row, requested -> approved -> done", async () => {
  const req = ev(1, "terminal_requested", { request_id: "r1", node: "box.example.test", command: "ls -l", by: "ngom" }, "human:ngom");
  const dec = ev(2, "terminal_decided", { request_id: "r1", decision: "approve", by: "ngom" }, "human:ngom");
  const res = ev(3, "terminal_result", { request_id: "r1", node: "box.example.test", exit_code: 0, bytes: 42, decision: "approve", output: "SECRET" }, "agent:box", { imported: 1, node_id: "box" });
  assert.equal((await terminal([req]))[0]!.state, "requested");
  assert.equal((await terminal([req, dec]))[0]!.state, "approved");
  const t = await terminal([req, dec, res]);
  assert.equal(t.length, 1);
  assert.deepEqual([t[0]!.state, t[0]!.machine, t[0]!.command, t[0]!.decision, t[0]!.exit_code, t[0]!.bytes, t[0]!.actor, t[0]!.result_actor],
    ["done", "box.example.test", "ls -l", "approve", 0, 42, "human:ngom", "agent:box"]);
  assert.ok(!JSON.stringify(t).includes("SECRET"));
});

test("a denied command ends at denied", async () => {
  const t = await terminal([
    ev(1, "terminal_requested", { request_id: "r2", node: "n", command: "rm x", by: "ngom" }, "human:ngom"),
    ev(2, "terminal_decided", { request_id: "r2", decision: "deny", by: "ngom" }, "human:ngom"),
  ]);
  assert.equal(t.length, 1);
  assert.equal(t[0]!.state, "denied");
});

test("a result without a request still shows, in any mission and the unscoped export", async () => {
  const res = ev(5, "terminal_result", { request_id: "r3", node: "n", exit_code: 2, bytes: 0, decision: "approve" }, "agent:n", { imported: 1 });
  const t = await terminal([res], "/mission/api/other/audit");
  assert.equal(t.length, 1);
  assert.equal(t[0]!.state, "done");
  assert.equal(t[0]!.command, undefined);
  const csv = await rows([res], "/mission/api/_/audit?format=csv");
  assert.match(csv, /terminal/);
});
