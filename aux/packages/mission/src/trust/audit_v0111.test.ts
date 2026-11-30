// v0.11.1 D45/D48: the goal judgement, the owner's confirm and the owner's override show in the audit (plain words).
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";
import { handleAudit } from "./audit.ts";
import { buildAuditTableModel } from "../../static/audit-tab.mjs";

// the core stamps principal "aux" on every event the mission service appends over the aux socket; who acted is payload.by
const ev = (seq: number, kind: string, payload: Record<string, unknown>, principal = kind.startsWith("mission_goal_") ? "aux" : "overlord") =>
  ({ seq, node_id: "n1", ts: new Date(1e12 + seq * 1000).toISOString(), kind, principal, hash: `h${seq}`, imported: 0, payload });

async function audit(events: unknown[], query = "") {
  const deps = {
    query: async (p: Record<string, unknown>) => {
      const kinds = p.types as string[];
      return { events: (events as { kind: string }[]).filter((e) => kinds.includes(e.kind)), has_more: false };
    },
    verify: async () => ({ ok: true }),
    head: async () => ({ seq: 9 }),
  };
  const srv = http.createServer((req, res) => void handleAudit(deps, req, res));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const port = (srv.address() as { port: number }).port;
  const r = await fetch(`http://127.0.0.1:${port}/mission/api/m1/audit${query}`);
  const body = await r.json();
  srv.close();
  return body as { rows: { category: string; kind: string; actor: string; summary: string; seq: number }[] };
}

const rows = [{ criterion: 1, text: "report the landing", verdict: "unmet" }];
const evs = [
  ev(1, "mission_goal_judgement", { mission_id: "m1", judgement_id: "j1", criteria: rows, by: "overlord" }),
  ev(2, "mission_goal_overridden", { mission_id: "m1", judgement_id: "j1", criterion: 1, verdict: "met", by: "human:cheng" }),
  ev(3, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j1", outcome: "done", by: "human:cheng" }),
  ev(4, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j2", outcome: "done", by: "overlord", note: "all goals met" }),
  ev(5, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j3", outcome: "done", by: "overlord", note: "no success goals" }),
  ev(6, "mission_goal_confirmed", { mission_id: "m2", judgement_id: "jx", outcome: "done", by: "overlord", note: "all goals met" }),
];

test("goal kinds: judgement and confirm under orders, override under overrides, other missions dropped", async () => {
  const orders = await audit(evs, "?category=orders");
  assert.deepEqual(orders.rows.map((r) => [r.seq, r.kind]).sort(), [[1, "mission_goal_judgement"], [3, "mission_goal_confirmed"], [4, "mission_goal_confirmed"], [5, "mission_goal_confirmed"]]);
  const overrides = await audit(evs, "?category=overrides");
  assert.deepEqual(overrides.rows.map((r) => [r.seq, r.kind, r.category]), [[2, "mission_goal_overridden", "overrides"]]);
  const all = await audit(evs);
  assert.equal(all.rows.length, 5);
});

test("plain words: owner confirmed / goals met finished by itself / no goals; who and when are on the row", async () => {
  const all = await audit(evs);
  const by = (seq: number) => all.rows.find((r) => r.seq === seq)!;
  assert.equal(by(3).summary, "Owner confirmed the goals");
  assert.equal(by(3).actor, "human:cheng");
  assert.equal(by(4).summary, "Goals met - finished by itself");
  assert.equal(by(4).actor, "overlord");
  assert.equal(by(5).summary, "No goals set - finished by itself");
  assert.match(by(2).summary, /^Owner changed the goal result/);
  assert.match(by(1).summary, /goals/i);
  assert.doesNotMatch(JSON.stringify(all.rows.map((r) => r.summary)), /mission_goal|_/);
  // the table model keeps those words and the actor and time columns
  const model = buildAuditTableModel({ mission_id: "m1", verified: { ok: true, head_seq: 9 }, rows: all.rows.map((r) => ({ ...r, ts: new Date(1e12 + r.seq * 1000).toISOString() })) });
  const row3 = model.rows.find((r: { seq: number }) => r.seq === 3)!;
  assert.deepEqual([row3.what, row3.actor], ["Owner confirmed the goals", "human:cheng"]);
  assert.ok(row3.time);
});

test("a confirm that ended the mission failed says so", async () => {
  const out = await audit([ev(1, "mission_goal_confirmed", { mission_id: "m1", judgement_id: "j", outcome: "failed", by: "human:cheng" })]);
  assert.equal(out.rows[0]!.summary, "Owner confirmed the goals (not all met, mission failed)");
});
