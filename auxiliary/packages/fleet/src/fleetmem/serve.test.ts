import assert from "node:assert/strict";
import test from "node:test";
import { pushToNodes, serveMemoryPull } from "./serve.ts";
import { FleetMemoryStore } from "./store.ts";

function setup(n: number) {
  const store = new FleetMemoryStore(":memory:");
  for (let i = 1; i <= n; i++) store.append({ item_id: `i${i}`, kind: "lesson", text: `t${i}`, proposal_id: `p${i}`, approved_by: "overlord", valid_from: "x" });
  const sent: { kind: string; to: string; payload: any }[] = [];
  return { store, sent, deps: { store, fleet: { send: async (m: any) => void sent.push(m) } } };
}
const pull = (since: number) => ({ from: "m-2.example.test", envelope: { payload: { since_version: since } } });

test("pull since 0 and since N return the right slice", async () => {
  const { deps, sent } = setup(3);
  await serveMemoryPull(deps, pull(0));
  await serveMemoryPull(deps, pull(2));
  assert.equal(sent[0]?.kind, "memory.items");
  assert.equal(sent[0]?.to, "m-2.example.test");
  assert.deepEqual(sent[0]?.payload.items.map((i: any) => i.version), [1, 2, 3]);
  assert.equal(sent[0]?.payload.version, 3);
  assert.deepEqual(sent[1]?.payload.items.map((i: any) => i.version), [3]);
});

test("more than 200 items are split across pulls", async () => {
  const { deps, sent } = setup(250);
  await serveMemoryPull(deps, pull(0));
  assert.equal(sent[0]?.payload.items.length, 200);
  assert.equal(sent[0]?.payload.more, true);
  await serveMemoryPull(deps, pull(200));
  assert.equal(sent[1]?.payload.items.length, 50);
  assert.equal(sent[1]?.payload.more, undefined);
});

test("pushToNodes sends unasked", async () => {
  const { deps, sent } = setup(2);
  await pushToNodes(deps, ["a", "b"], 1);
  assert.deepEqual(sent.map((m) => m.to), ["a", "b"]);
  assert.equal(sent[0]?.payload.items.length, 1);
});
