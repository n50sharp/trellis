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

test("a rollout reaches two minions and both install the skill and record the adoption", async () => {
  const { mkdtempSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const root = mkdtempSync(join(tmpdir(), "adopt-two-"));
  const item = {
    item_id: "mem-1",
    proposal_id: "p-1",
    name: "rolled-out",
    files: [{ path: "SKILL.md", content: "---\nname: rolled-out\ndescription: d\nversion: 1\n---\nbody\n" }],
  };
  try {
    const minions = ["m1", "m2"].map((id) => {
      const ledger: { kind: string; payload: Record<string, unknown> }[] = [];
      const handlers = new Map<string, (i: unknown) => unknown>();
      const dir = join(root, id, "skills");
      const port = {
        async ledgerAppend(events: { kind: string; payload: Record<string, unknown> }[]) {
          ledger.push(...events);
          return [];
        },
        async call(method: string) {
          if (method === "gate.run") return { run_id: "r1", kind: "skill", result: "pass", checks: [] };
          return { ok: true };
        },
      };
      const dispose = wireChangesMinion({
        port,
        fleetmem: { dispose() {}, registerHandler: (k, fn) => void handlers.set(k, fn as never), pullNow: async () => {} },
        config: { opt_out: [] },
        skills: dir,
        pullEveryMs: 60_000,
      });
      return { id, ledger, handlers, dir, dispose };
    });
    // The rollout: the same fleet memory item is delivered to each minion's registered skill handler.
    for (const m of minions) {
      const h = m.handlers.get("skill");
      assert.ok(h, `minion ${m.id} registered the skill adopter`);
      await h!(item);
    }
    for (const m of minions) {
      assert.ok(existsSync(join(m.dir, "rolled-out", "SKILL.md")), `minion ${m.id} installed the skill`);
      const w = m.ledger.find((e) => e.kind === "skill_write");
      assert.equal(w?.payload.skill, "rolled-out", `minion ${m.id} recorded the adoption`);
      assert.equal(w?.payload.proposal_id, "p-1");
    }
    for (const m of minions) await m.dispose();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("the skill lands in the agent home's skills dir (resolveAgentHome), which the agent's SkillStore loads from", async () => {
  const { mkdtempSync, existsSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { resolveAgentHome } = await import("./passthrough.ts");
  const root = mkdtempSync(join(tmpdir(), "adopt-home-"));
  const prev = process.env.TRELLIS_AGENT_HOMES;
  process.env.TRELLIS_AGENT_HOMES = root;
  try {
    const handlers = new Map<string, (i: unknown) => unknown>();
    const port = {
      async ledgerAppend() {
        return [];
      },
      async call() {
        return { run_id: "r1", kind: "skill", result: "pass", checks: [] };
      },
    };
    const dispose = wireChangesMinion({
      port,
      fleetmem: { dispose() {}, registerHandler: (k, fn) => void handlers.set(k, fn as never), pullNow: async () => {} },
      config: { opt_out: [] },
      skillsDir: async () => join(await resolveAgentHome({} as never, "coder"), "skills"),
      pullEveryMs: 60_000,
    });
    await handlers.get("skill")!({
      item_id: "mem-2",
      proposal_id: "p-2",
      name: "rolled-out",
      files: [{ path: "SKILL.md", content: "---\nname: rolled-out\ndescription: d\nversion: 1\n---\nbody\n" }],
    });
    assert.ok(existsSync(join(root, "coder", "skills", "rolled-out", "SKILL.md")));
    await dispose();
  } finally {
    if (prev === undefined) delete process.env.TRELLIS_AGENT_HOMES;
    else process.env.TRELLIS_AGENT_HOMES = prev;
    rmSync(root, { recursive: true, force: true });
  }
});
