import { test } from "node:test";
import assert from "node:assert/strict";
import { proposeT1Change, changeToolSpec, type ChangeDeps } from "./change.ts";

const files = [{ path: "skills/example-test/SKILL.md", content: "---\nname: example-test\n---\nbody" }];
const input = { kind: "skill" as const, name: "example-test", files, rationale: "why" };

function mk(over: Partial<ChangeDeps> = {}) {
  const log: string[] = [];
  const sent: any[] = [];
  const appended: any[] = [];
  const deps: ChangeDeps = {
    classify: () => ({ tier: "T1", reason: "skill" }),
    runGate: async () => (log.push("gate"), { result: "pass", checks: [{ name: "lint:name", ok: true, detail: "ok" }], candidate_hash: "h1", run_id: "r1" }),
    append: async (e) => (log.push("append"), appended.push(...e)),
    send: async (m) => (log.push("send"), sent.push(m)),
    readEvents: async () => [
      ...Array.from({ length: 25 }, (_, i) => ({ id: `e${i}`, kind: "tool_call" })),
      { id: "w1", kind: "skill_write", payload: { skill: "example-test", diff_ref: "blob:d1" } },
    ],
    now: () => 1,
    ...over,
  };
  return { deps, log, sent, appended };
}

test("non-T1 is refused", async () => {
  const { deps, log } = mk({ classify: () => ({ tier: "T0", reason: "memory" }) });
  const r = await proposeT1Change(deps, input);
  assert.equal(r.ok, false);
  assert.deepEqual(log, []);
});

test("gate failure blocks submit", async () => {
  const { deps, sent, appended } = mk({ runGate: async () => ({ result: "fail", checks: [{ name: "lint:name", ok: false, detail: "bad" }], candidate_hash: "h" }) });
  const r = await proposeT1Change(deps, input);
  assert.equal(r.ok, false);
  assert.ok(!r.ok && r.gate);
  assert.equal(sent.length, 0);
  assert.equal(appended.length, 0);
});

test("happy path order and payload", async () => {
  const { deps, log, sent, appended } = mk();
  const r = await proposeT1Change(deps, { ...input, mission_id: "m1" });
  assert.ok(r.ok);
  assert.deepEqual(log, ["gate", "append", "send"]);
  assert.equal(appended[0].kind, "change_proposed");
  assert.equal(appended[0].payload.hash, "h1");
  assert.equal(appended[0].payload.diff_ref, "blob:d1");
  assert.equal(appended[0].payload.source_event_ids.length, 20);
  assert.equal(sent[0].kind, "change.propose");
  assert.equal(sent[0].payload.files.length, 1);
  assert.match(sent[0].payload.diff, /\+\+\+ b\/skills\/example-test\/SKILL.md/);
  assert.equal(sent[0].payload.mission_id, "m1");
});

test("oversize", async () => {
  const { deps, log } = mk();
  const r = await proposeT1Change(deps, { ...input, files: [{ path: "skills/x/SKILL.md", content: "a".repeat(70_000) }] });
  assert.deepEqual(r, { ok: false, reason: "too large" });
  assert.deepEqual(log, []);
});

test("tool reads candidate and reports", async () => {
  const { deps, sent } = mk();
  const spec = changeToolSpec({ ...deps, readCandidate: async () => files });
  assert.equal(spec.name, "change_propose");
  const out = await spec.run({ kind: "skill", name: "example-test", rationale: "why" }, {} as any, new AbortController().signal);
  assert.match((out as any).text, /Submitted change/);
  assert.equal(sent.length, 1);
});
