import assert from "node:assert/strict";
import test from "node:test";
import { FleetMemoryStore } from "../fleetmem/store.ts";
import { createChanges } from "./decide.ts";

/** A fake core: gate.run serves a lint config; the T1 gate fails a candidate containing "FORBIDDEN". */
export function fakeCore(_expect: "pass" | "fail") {
  return {
    gateRun: async () => ({
      run_id: "r1",
      kind: "t1",
      files: [
        { name: "lint.json", content: JSON.stringify({ name_re: "^[a-z][a-z0-9-]*$", max_bytes: 65536, forbid_patterns: ["FORBIDDEN"], required_frontmatter: ["name", "description"] }), sha256: "" },
        { name: "prompt_snapshots.json", content: "{}", sha256: "" },
      ],
    }),
    gateReport: async () => ({ ok: true }),
  } as never;
}

const good = [{ path: "skills/queue-check/SKILL.md", content: "---\nname: queue-check\ndescription: check the queue\n---\nbody\n" }];
const bad = [{ path: "skills/queue-check/SKILL.md", content: "---\nname: queue-check\ndescription: d\n---\nFORBIDDEN\n" }];
const mk = (files: unknown, extra: Record<string, unknown> = {}) => ({
  from: "m-1.example.test",
  envelope: { kind: "change.propose", payload: { proposal_id: "p1", tier: "T1", kind: "skill", name: "queue-check", files, diff: "+a\n-b", rationale: "Checks the queue. Then more.", mission_id: "mi1", ...extra } },
});

function setup() {
  const ledger: { kind: string; payload: any }[] = [];
  const svc = createChanges({ memory: new FleetMemoryStore(":memory:"), core: fakeCore("pass"), append: async (e) => void ledger.push(...(e as any)) });
  return { svc, ledger };
}

test("intake stores pending, re-runs the gate and appends change_proposed", async () => {
  const { svc, ledger } = setup();
  const r = await svc.intake(mk(good));
  assert.equal(r.state, "pending");
  assert.equal(r.gate.result, "pass");
  assert.deepEqual(r.summary, { files: 1, added: 1, removed: 1 });
  const ev = ledger.find((e) => e.kind === "change_proposed")!;
  assert.equal(ev.payload.what, "add skill queue-check: Checks the queue.");
  assert.equal(ev.payload.mission_id, "mi1");
});

test("a minion report of pass with failing files is stored as fail", async () => {
  const { svc } = setup();
  const r = await svc.intake(mk(bad, { gate: { result: "pass" } }));
  assert.equal(r.gate.result, "fail");
  assert.deepEqual(r.gate.minion, { result: "pass" });
  assert.equal(svc.store.get("p1")?.gate.result, "fail");
});

test("T3 and unclassified are refused", async () => {
  const { svc } = setup();
  await assert.rejects(svc.intake(mk([{ path: "core/x.go", content: "x" }])), /E_FORBIDDEN/);
  await assert.rejects(svc.intake(mk([{ path: "zzz/x", content: "x" }])), /E_FORBIDDEN/);
  assert.equal(svc.list().length, 0);
});
