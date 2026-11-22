// T078 step 1: every tool with a policy asks core policy.decide after schema validation and before running
// (specs/007-m2-join-and-trust/spec.md design decision 14, scenario 12; E10-S01, E10-S05).
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createDefaultRegistry, POLICY_DENIAL_CODES, type PolicyAnswer, type PolicyRequest, type ToolCore } from "./index.ts";
import { makeCtx, rmrf, tempDir, text } from "./testutil.ts";

function core(answer: (r: PolicyRequest) => PolicyAnswer | Promise<PolicyAnswer>, seen: PolicyRequest[] = []): ToolCore {
  return {
    async policyDecide(r) {
      seen.push(r);
      return answer(r);
    },
  };
}

test("default policies: file, exec and net actions with path, argv and host; todo and clarify ask nothing", async () => {
  const ws = tempDir();
  try {
    fs.writeFileSync(path.join(ws, "a.txt"), "hello");
    const seen: PolicyRequest[] = [];
    const reg = createDefaultRegistry();
    const ctx = makeCtx(ws, { core: core(() => ({ decision: "permit", policy_ids: ["p"] }), seen), fetch: async () => ({ status: 200, headers: { get: () => "text/plain" }, text: async () => "ok" }) });
    let i = 0;
    const call = (n: string, a: unknown) => reg.runTool(n, a, { ...ctx, toolCallId: `t${++i}` });
    const cases: Array<[string, unknown, string, (r: PolicyRequest) => void]> = [
      ["read_file", { path: "a.txt" }, "fs.read", (r) => assert.equal(r.resource.path, path.join(ws, "a.txt"))],
      ["list_dir", {}, "fs.read", (r) => assert.equal(r.resource.path, ws)],
      ["search_files", { pattern: "hello" }, "fs.read", (r) => assert.equal(r.resource.path, ws)],
      ["write_file", { path: "b.txt", content: "x" }, "fs.write", (r) => assert.equal(r.resource.path, path.join(ws, "b.txt"))],
      ["edit_file", { path: "b.txt", old_string: "x", new_string: "y" }, "fs.write", (r) => assert.equal(r.resource.path, path.join(ws, "b.txt"))],
      ["shell", { command: "echo hi" }, "exec.run", (r) => { assert.equal(r.resource.path, ws); assert.equal(r.resource.attrs?.argv, "echo hi"); }],
      ["process", { action: "start", command: "echo bg" }, "exec.run", (r) => assert.equal(r.resource.attrs?.argv, "echo bg")],
      ["web_fetch", { url: "https://example.test/x?y=1" }, "net.request", (r) => assert.equal(r.resource.host, "example.test")],
    ];
    for (const [tool, args, action, check] of cases) {
      const before = seen.length;
      const r = await call(tool, args);
      assert.equal(r.isError, undefined, `${tool}: ${text(r)}`);
      assert.equal(seen.length, before + 1, `${tool} asked once`);
      const req = seen.at(-1)!;
      assert.equal(req.action, action, tool);
      assert.equal(req.principal, "", "the core fills in the caller principal");
      assert.equal(req.context.workspace_root, ws);
      assert.ok(req.context.risk >= 1 && req.context.risk <= 3, `${tool} routine risk`);
      check(req);
    }
    const before = seen.length;
    assert.equal((await call("todo", { todos: [{ content: "a", status: "pending" }] })).isError, undefined);
    await call("clarify", { question: "which?" });
    await call("process", { action: "list" });
    assert.equal(seen.length, before, "todo, clarify and process list ask nothing");
    await reg.endSession(ctx.sessionId);
  } finally {
    rmrf(ws);
  }
});

test("forbid, hard line and ask refuse before the tool runs, each with one next step", async () => {
  const ws = tempDir();
  try {
    const reg = createDefaultRegistry();
    const out = path.join(ws, "ran.txt");
    const answers: Record<string, PolicyAnswer> = {
      forbid: { decision: "forbid", policy_ids: ["deny-x"] },
      hard: { decision: "forbid", hardline: true, policy_ids: ["hl-disk-wipe"] },
      ask: { decision: "ask", policy_ids: [] },
    };
    for (const [k, a] of Object.entries(answers)) {
      const ctx = makeCtx(ws, { core: core(() => a) });
      const r = await reg.runTool("shell", { command: `echo ${k} > ran.txt` }, ctx);
      assert.equal(r.isError, true);
      const t = text(r);
      const code = t.split(" ")[0]!;
      assert.equal(code, k === "forbid" ? "E_POLICY_FORBID" : k === "hard" ? "E_HARDLINE" : "E_POLICY_ASK", t);
      assert.ok(POLICY_DENIAL_CODES.has(code));
      if (k === "ask") assert.match(t, /escalate tool/);
      else assert.match(t, /Do not retry/);
      assert.equal(fs.existsSync(out), false, `${k}: the shell never ran`);
      await reg.endSession(ctx.sessionId);
    }
    // a write outside the workspace is asked about with its absolute path, so the core can answer ask
    const seen: PolicyRequest[] = [];
    const ctx = makeCtx(ws, { core: core((r) => ({ decision: r.resource.path?.startsWith(ws) ? "permit" : "ask" }), seen) });
    const r = await reg.runTool("write_file", { path: path.join(ws, "..", "outside.txt"), content: "x" }, ctx);
    assert.match(text(r), /^E_POLICY_ASK fs\.write/);
    assert.equal(seen[0]!.resource.path, path.resolve(ws, "..", "outside.txt"));
  } finally {
    rmrf(ws);
  }
});

test("no core client or a failing policy call refuses with E_UNAVAILABLE, never a silent allow", async () => {
  const ws = tempDir();
  try {
    const reg = createDefaultRegistry();
    const noCore = { ...makeCtx(ws), core: undefined };
    const r1 = await reg.runTool("write_file", { path: "x.txt", content: "x" }, noCore);
    assert.match(text(r1), /^E_UNAVAILABLE /);
    const blobOnly = { ...makeCtx(ws), core: { blobPut: async () => "sha" } };
    assert.match(text(await reg.runTool("shell", { command: "echo hi" }, blobOnly)), /^E_UNAVAILABLE /);
    const broken = makeCtx(ws, { core: core(() => { throw new Error("socket closed"); }) });
    assert.match(text(await reg.runTool("read_file", { path: "x.txt" }, broken)), /^E_UNAVAILABLE policy check failed \(socket closed\)/);
    assert.equal(fs.existsSync(path.join(ws, "x.txt")), false);
    // tools without a policy still run without a core
    assert.equal((await reg.runTool("todo", { todos: [] }, noCore)).isError, undefined);
  } finally {
    rmrf(ws);
  }
});

test("schema validation comes first: bad arguments never reach policy.decide", async () => {
  const ws = tempDir();
  try {
    const seen: PolicyRequest[] = [];
    const reg = createDefaultRegistry();
    const r = await reg.runTool("shell", { cmd: "x" }, makeCtx(ws, { core: core(() => ({ decision: "permit" }), seen) }));
    assert.match(text(r), /^E_BAD_REQUEST/);
    assert.equal(seen.length, 0);
  } finally {
    rmrf(ws);
  }
});
