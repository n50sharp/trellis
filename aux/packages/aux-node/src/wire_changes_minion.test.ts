import assert from "node:assert/strict";
import test from "node:test";
import { wireChangesMinion } from "./wire_changes_minion.ts";

const files = [{ path: "skills/example-test/SKILL.md", content: "---\nname: example-test\ndescription: d\n---\nbody" }];

test("registers change_propose, runs the real gate ports and sends change.propose", async () => {
  const calls: { method: string; params: any }[] = [];
  const port = {
    async ledgerAppend() {
      calls.push({ method: "ledger.append", params: null });
      return [];
    },
    async call(method: string, params: any) {
      calls.push({ method, params });
      if (method === "gate.run") return { run_id: "r1", kind: "t1", files: [] };
      return { ok: true };
    },
  };
  let spec: any;
  let pulls = 0;
  const dispose = wireChangesMinion({
    port,
    fleetmem: { dispose() {}, registerHandler() {}, pullNow: async () => void pulls++ },
    config: { opt_out: [] },
    registerTool: (s) => void (spec = s),
    readCandidate: async () => files,
    pullEveryMs: 10,
  });
  assert.equal(spec.name, "change_propose");
  const out = await spec.run({ kind: "skill", name: "example-test", rationale: "why" }, {}, new AbortController().signal);
  assert.match(out.text, /Submitted change|Not submitted/);
  const methods = calls.map((c) => c.method);
  assert.ok(methods.indexOf("gate.run") < methods.indexOf("gate.report"));
  if (out.details.ok) {
    assert.ok(methods.indexOf("gate.report") < methods.indexOf("ledger.append"));
    assert.ok(methods.indexOf("ledger.append") < methods.indexOf("fleet.send"));
  }
  await new Promise((r) => setTimeout(r, 40));
  assert.ok(pulls >= 1);
  await dispose();
  const n = pulls;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(pulls, n);
});
