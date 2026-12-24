import assert from "node:assert/strict";
import test from "node:test";
import { intakeMemoryProposal } from "./intake.ts";
import { FleetMemoryStore } from "./store.ts";

function setup() {
  const store = new FleetMemoryStore(":memory:");
  const events: { kind: string; payload: Record<string, unknown> }[] = [];
  const deps = { store, append: async (e: typeof events) => void events.push(...e) };
  const propose = (proposal_id: string, text: string) =>
    intakeMemoryProposal(deps, { from: "m-1.example.test", envelope: { payload: { proposal_id, item_id: `i-${proposal_id}`, text, sensitivity: "internal", scope: "fleet", source_event_ids: [] } } });
  return { store, events, propose };
}

test("accepted proposals get increasing versions and a memory_decided event", async () => {
  const { events, propose } = setup();
  const a = await propose("p1", "restart the example.test service after a config change");
  const b = await propose("p2", "prefer the staging queue first");
  assert.deepEqual([a.decision, a.version, b.decision, b.version], ["accepted", 1, "accepted", 2]);
  assert.deepEqual(events.map((e) => e.kind), ["memory_proposed", "memory_decided", "memory_proposed", "memory_decided"]);
  assert.equal(events[1]?.payload.version, 1);
});

test("rejects a secret pattern and an exact duplicate with reasons", async () => {
  const { store, events, propose } = setup();
  const s = await propose("p1", "use api_key=abcdef123456 for the call");
  assert.deepEqual([s.decision, s.reason], ["rejected", "secret pattern"]);
  await propose("p2", "same lesson");
  const d = await propose("p3", "same lesson");
  assert.deepEqual([d.decision, d.reason], ["rejected", "duplicate"]);
  assert.equal(store.since(0).length, 1);
  assert.equal(events.filter((e) => e.kind === "memory_decided").at(-1)?.payload.reason, "duplicate");
});
