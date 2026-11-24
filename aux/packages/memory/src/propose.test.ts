import { test } from "node:test";
import assert from "node:assert/strict";
import { proposeFleetMemory } from "./propose.ts";
import { redactForFleet } from "./redact.ts";
import { remember } from "./remember.ts";
import { fixture, NOW } from "./testdata/helpers.ts";

test("append before send; item is scope fleet; text redacted", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("lesson", { agent_id: "a1" });
  const order: string[] = [];
  const sent: any[] = [];
  const appended: any[] = [];
  const deps = {
    remember: (i: any) => remember(db, i, { append: ledger.append, now: () => NOW }),
    send: (m: any) => { order.push("send"); sent.push(m); },
    redact: (x: string) => redactForFleet(x),
    append: async (evs: any[]) => { order.push("append"); appended.push(...evs); return evs.map((_e, i) => ({ seq: 900 + i, event_id: `e${i}`, hash: "h", ts: new Date(NOW).toISOString() })) as any; },
  };
  const { proposal_id } = await proposeFleetMemory(deps, {
    text: "deploy needs password=hunter2hunter2 never", agent_id: "a1", source_event_ids: [src.event_id],
  });
  assert.deepEqual(order, ["append", "send"]);
  assert.equal(appended[0].kind, "memory_proposed");
  assert.equal(sent[0].kind, "memory.propose");
  assert.equal(sent[0].payload.proposal_id, proposal_id);
  assert.ok(!sent[0].payload.text.includes("hunter2"));
  const row = db.stmt("SELECT scope FROM memory_items WHERE item_id = ?").get(sent[0].payload.item_id) as { scope: string };
  assert.equal(row.scope, "fleet");
});

test("secret items are not proposed", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  let calls = 0;
  const deps = {
    remember: async () => { calls++; return { item_id: "x", event_id: "y" }; },
    send: () => { calls++; }, redact: (x: string) => redactForFleet(x), append: async () => { calls++; return []; },
  };
  await assert.rejects(proposeFleetMemory(deps, { text: "x", agent_id: "a1", sensitivity: "secret", source_event_ids: ["e"] }));
  assert.equal(calls, 0);
  void db; void ledger;
});
