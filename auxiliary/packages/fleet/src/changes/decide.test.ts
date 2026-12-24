import assert from "node:assert/strict";
import test from "node:test";
import { FleetMemoryStore } from "../fleetmem/store.ts";
import { createChanges } from "./decide.ts";
import { fakeCore } from "./intake.test.ts";

const files = [{ path: "skills/queue-check/SKILL.md", content: "---\nname: queue-check\ndescription: check the queue\n---\nbody\n" }];
const payload = { proposal_id: "p1", tier: "T1", kind: "skill", name: "queue-check", files, diff: "+a\n+b\n-c", rationale: "Checks the queue first. More text." };

function setup() {
  const memory = new FleetMemoryStore(":memory:");
  const ledger: { kind: string; payload: any }[] = [];
  const svc = createChanges({ memory, core: fakeCore("pass"), append: async (e) => void ledger.push(...(e as any)) });
  return { memory, ledger, svc };
}

test("approve records a skill item at the next version and change_decided", async () => {
  const { memory, ledger, svc } = setup();
  memory.append({ item_id: "l1", kind: "lesson", text: "x", proposal_id: "q", approved_by: "overlord", valid_from: "2026-11-25T00:00:00Z" });
  await svc.intake({ from: "m-1.example.test", envelope: { payload } });
  const r = await svc.decide("p1", { decision: "approve", by: "ana" });
  assert.equal(r.state, "approved");
  assert.equal(r.version, 2);
  const item = memory.since(1)[0]!;
  assert.equal(item.kind, "skill");
  assert.equal(item.approved_by, "human:ana");
  assert.equal(item.proposal_id, "p1");
  assert.deepEqual(item.skill?.files, files);
  const ev = ledger.find((e) => e.kind === "change_decided")!;
  assert.equal(ev.payload.decision, "approved");
  assert.equal(ev.payload.decided_by, "human:ana");
  assert.equal(svc.store.get("p1")?.state, "approved");
});

test("reject records nothing in memory", async () => {
  const { memory, ledger, svc } = setup();
  await svc.intake({ envelope: { payload } });
  const r = await svc.decide("p1", { decision: "reject", by: "ana", note: "not now" });
  assert.equal(r.state, "rejected");
  assert.equal(memory.since(0).length, 0);
  assert.equal(svc.store.get("p1")?.note, "not now");
  assert.equal(ledger.find((e) => e.kind === "change_decided")?.payload.decision, "rejected");
});
