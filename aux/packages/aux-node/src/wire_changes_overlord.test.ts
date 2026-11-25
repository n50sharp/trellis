import assert from "node:assert/strict";
import test from "node:test";
import { wireChangesOverlord } from "./wire_changes_overlord.ts";
import { fakeCore } from "../../fleet/src/changes/intake.test.ts";

test("change.propose is intaken and an approval id change:<id> decides it", async () => {
  const ledger: { kind: string; payload: any }[] = [];
  let cb: ((d: any) => void) | undefined;
  const core = fakeCore("pass") as any;
  const port = {
    call: async (m: string, p: any) => (m === "gate.run" ? core.gateRun(p.kind, p.candidate_ref) : core.gateReport(p)),
    subscribe: (_k: string[], f: (d: any) => void) => ((cb = f), () => {}),
  };
  const w = wireChangesOverlord({ port, append: async (e: any) => void ledger.push(...e) });
  const files = [{ path: "skills/queue-check/SKILL.md", content: "---\nname: queue-check\ndescription: d\n---\nbody\n" }];
  cb!({ from: "m-1.example.test", envelope: { kind: "change.propose", payload: { proposal_id: "p1", tier: "T1", kind: "skill", name: "queue-check", files, diff: "+a", rationale: "R." } } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(w.service.list({ state: "pending" }).length, 1);
  const r = await w.decide("change:p1", { decision: "approve", by: "ana" });
  assert.equal(r.version, 1);
  assert.ok(ledger.some((e) => e.kind === "change_decided"));
  await w();
});
