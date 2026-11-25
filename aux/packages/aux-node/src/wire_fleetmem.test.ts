import assert from "node:assert/strict";
import test from "node:test";
import { wireFleetMemory, type FleetMemoryPort } from "./wire_fleetmem.ts";

type D = { from?: string; envelope: { kind: string; sender?: string; payload?: unknown } };

/** A fake fleet: nodes share a bus; a minion's fleet.send goes to the overlord, the overlord's to `to`. */
function fakeFleet() {
  const subs: { node: string; kinds: string[]; cb: (d: D) => void }[] = [];
  const ledger: { kind: string; payload: any }[] = [];
  const settle: Promise<unknown>[] = [];
  const deliver = (node: string, d: D) => subs.filter((s) => s.node === node && s.kinds.includes(d.envelope.kind)).forEach((s) => s.cb(d));
  const port = (node: string, role: string): FleetMemoryPort => ({
    hello: async () => ({ role }),
    call: async (_m: string, p: any) => {
      const msg = p as { kind: string; to?: string; payload: unknown };
      const target = role === "overlord" ? (msg.to as string) : "overlord";
      queueMicrotask(() => deliver(target, { from: node, envelope: { kind: msg.kind, sender: node, payload: msg.payload } }));
      return {};
    },
    subscribe: (kinds, cb) => {
      const s = { node, kinds, cb };
      subs.push(s);
      return () => void subs.splice(subs.indexOf(s), 1);
    },
    ledgerAppend: async (e) => void ledger.push(...(e as any)),
  });
  return { port, ledger, settle };
}
const tick = () => new Promise((r) => setTimeout(r, 20));

test("minion propose -> overlord accept -> second minion pulls the item", async () => {
  const f = fakeFleet();
  const over = wireFleetMemory({ port: f.port("overlord", "overlord"), role: "overlord" });
  // a lesson proposed by minion 1 reaches the overlord as memory.propose
  f.port("m-1.example.test", "minion").call("fleet.send", {
    kind: "memory.propose",
    payload: { proposal_id: "p1", item_id: "i1", text: "check the example.test queue first", sensitivity: "internal", scope: "fleet", source_event_ids: [] },
  });
  await tick();
  assert.deepEqual(f.ledger.map((e) => e.kind), ["memory_proposed", "memory_decided"]);
  assert.equal(f.ledger[1]?.payload.decision, "accepted");

  const seen: any[] = [];
  const m2 = wireFleetMemory({ port: f.port("m-2.example.test", "minion") });
  m2.registerHandler("lesson", (i) => void seen.push(i));
  await m2.pullNow();
  await tick();
  assert.equal(seen.length, 1);
  assert.equal(seen[0].version, 1);
  assert.equal(seen[0].text, "check the example.test queue first");

  // a second pull sends since_version 1 and delivers nothing new
  await m2.pullNow();
  await tick();
  assert.equal(seen.length, 1);
  await m2.dispose();
  await over.dispose();
});
