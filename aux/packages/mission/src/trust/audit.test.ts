import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleAudit } from "./audit.ts";

const ev = (seq: number, kind: string, payload: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ seq, node_id: "n1", ts: new Date(1e12 + seq * 1000).toISOString(), kind, principal: "agent:x", hash: `h${seq}`, imported: 0, payload, ...extra });

async function call(events: unknown[], path: string, opts: { pageCap?: number } = {}) {
  const calls: Record<string, unknown>[] = [];
  const deps = {
    query: async (p: Record<string, unknown>) => {
      calls.push(p);
      const after = Number(p.after_seq ?? 0);
      const local = (events as { seq: number; imported?: number }[]).filter((e) => !e.imported);
      const rest = local.filter((e) => e.seq > after).slice(0, opts.pageCap ?? 1000);
      const total = local.filter((e) => e.seq > after).length;
      return { events: rest, next_after_seq: rest.at(-1)?.seq, has_more: total > rest.length };
    },
    verify: async () => ({ ok: true }),
    head: async () => ({ seq: 99 }),
    read: async (p: Record<string, unknown>) => {
      assert.equal((p.filter as { imported?: boolean }).imported, true);
      return { events: (events as { imported?: number }[]).filter((e) => e.imported) };
    },
  };
  const srv = http.createServer((req, res) => void handleAudit(deps, req, res));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  const r = await fetch(`http://127.0.0.1:${port}${path}`);
  const body = await r.text();
  srv.close();
  return { r, body, calls };
}

const evs = [
  ev(1, "pane_observed", { mission_id: "m1", pane_id: "p1" }),
  ev(2, "pane_action", { mission_id: "m1", pane_id: "p1", mode: "supervisor", mode_rule: "sop:x", result: "ok" }),
  ev(3, "pane_action", { mission_id: "m2", pane_id: "p9" }),
  ev(4, "mission_mode_set", { mission_id: "m1", mode: "advisor" }),
  ev(5, "pane_action", { pane_id: "p1", result: "ok" }, { node_id: "minion-a", imported: 1 }),
  ev(6, "mission_msg", { mission_id: "m1", text: "hi" }, { principal: "human:ngom" }),
  ev(7, "mission_msg", { mission_id: "m1", text: "bot" }),
];

test("each category picks its kinds, other missions dropped, imported kept with node_id", async () => {
  const ex = JSON.parse((await call(evs, "/mission/api/m1/audit?category=executions")).body);
  assert.deepEqual(ex.rows.map((r: { seq: number }) => r.seq), [5, 2]);
  assert.equal(ex.verified.head_seq, 99);
  assert.equal(ex.rows[0].imported, true);
  assert.equal(ex.rows[0].node_id, "minion-a");
  assert.equal(ex.rows[1].mode_rule, "sop:x");
  assert.deepEqual(ex.verified.ok, true);
  const ov = JSON.parse((await call(evs, "/mission/api/m1/audit?category=overrides")).body);
  assert.deepEqual(ov.rows.map((r: { kind: string }) => r.kind), ["mission_mode_set"]);
  const or = JSON.parse((await call(evs, "/mission/api/m1/audit?category=orders")).body);
  assert.deepEqual(or.rows.map((r: { seq: number }) => r.seq), [6]);
  const ob = JSON.parse((await call(evs, "/mission/api/m1/audit?category=observations")).body);
  assert.equal(ob.rows.length, 1);
});

test("csv has a header and rows", async () => {
  const { r, body } = await call(evs, "/mission/api/m1/audit?category=executions&format=csv");
  assert.match(r.headers.get("content-type") ?? "", /text\/csv/);
  const lines = body.trim().split("\n");
  assert.equal(lines[0], "category,ts,seq,node_id,imported,actor,kind,summary,mode,mode_rule,hash");
  assert.equal(lines.length, 3);
});

test("paging stops at the cap", async () => {
  const many = Array.from({ length: 6000 }, (_, i) => ev(i + 1, "pane_observed", { mission_id: "m1", pane_id: "p1" }));
  const { body, calls } = await call(many, "/mission/api/m1/audit");
  const j = JSON.parse(body);
  assert.equal(j.rows.length, 5000);
  assert.equal(j.has_more, true);
  assert.equal(calls.length, 5);
});

test("approvals by reason, stop events only inside the mission window", async () => {
  const mk = (seq: number, kind: string, payload: Record<string, unknown>, principal = "human:o") => ev(seq, kind, payload, { principal });
  const list = [
    mk(1, "approval_decided", { request_id: "order:m1:1", reason: "approved" }),
    mk(2, "approval_decided", { request_id: "order:m1:2", reason: "denied by owner" }),
    mk(3, "stop_set", {}), // seq 3 ts inside window
    mk(900, "stop_set", {}), // far outside
  ];
  const deps = {
    query: async () => ({ events: list }), verify: async () => ({ ok: true }),
    missions: { get: () => ({ created_at: new Date(1e12).toISOString(), updated_at: new Date(1e12 + 10000).toISOString() }) },
  };
  const srv = http.createServer((req, res) => void handleAudit(deps, req, res));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  const j = JSON.parse(await (await fetch(`http://127.0.0.1:${port}/mission/api/m1/audit`)).text());
  srv.close();
  const by = (c: string) => j.rows.filter((r: { category: string }) => r.category === c).map((r: { seq: number }) => r.seq);
  assert.deepEqual(by("orders"), [1]);
  assert.deepEqual(by("overrides").sort(), [2, 3]);
});
