import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { obj, str, int, opt } from "@earendil-works/pi-schema";
import { Registry, capText, crossToolsetMentions, ToolError, type ToolSpec } from "./registry.ts";
import { builtinTools } from "./index.ts";
import { makeCtx, text, tempDir, rmrf } from "./testutil.ts";

function spec(over: Partial<ToolSpec> = {}): ToolSpec {
  return {
    name: "echo",
    description: "Echo a value.",
    schema: obj({ v: str(), n: opt(int()) }),
    toolset: "test",
    available: () => true,
    timeoutMs: 1000,
    maxResultBytes: 1000,
    parallelSafe: true,
    async run(args: any) {
      return `echo ${args.v}`;
    },
    ...over,
  };
}

test("register, list, forAgent by toolset, duplicate and bad names refused", () => {
  const r = new Registry();
  r.register(spec());
  r.register(spec({ name: "other", toolset: "x" }));
  assert.deepEqual(r.list().map((t) => t.name), ["echo", "other"]);
  assert.deepEqual(r.forAgent(["x"]).map((t) => t.name), ["other"]);
  assert.deepEqual(r.forAgent([]).length, 0);
  assert.throws(() => r.register(spec()), /already registered/);
  assert.throws(() => r.register(spec({ name: "Bad-Name" })), /must match/);
});

test("toAgentTools: pi-agent-core shape, execution mode, unavailable tools hidden", async () => {
  const r = new Registry();
  r.register(spec());
  r.register(spec({ name: "seq", parallelSafe: false, replay: "safe" }));
  r.register(spec({ name: "nope", available: () => "missing binary" }));
  r.register(spec({ name: "off", available: () => false }));
  r.register(spec({ name: "boom", available: () => { throw new Error("x"); } }));
  const ctx = makeCtx("/tmp");
  const tools = await r.toAgentTools(ctx);
  assert.deepEqual(tools.map((t) => t.name), ["echo", "seq"]);
  assert.equal(tools[0]!.executionMode, "parallel");
  assert.equal(tools[1]!.executionMode, "sequential");
  assert.equal(tools[1]!.replay, "safe");
  assert.equal(tools[0]!.label, "echo");
  assert.equal((tools[0]!.parameters as any).type, "object");
  const res = await tools[0]!.execute("call-1", { v: "hi" });
  assert.equal(text(res), "echo hi");
  assert.equal(res.isError, undefined);
  const av = await r.availability(ctx);
  assert.deepEqual(av.hidden.map((h) => h.name), ["nope", "off", "boom"]);
  assert.equal(av.hidden[0]!.reason, "missing binary");
  assert.deepEqual((await r.toAgentTools(ctx, ["none"])).length, 0);
});

test("invalid arguments become an error result", async () => {
  const r = new Registry().register(spec());
  const res = await r.runTool("echo", { v: 3 }, makeCtx("/tmp"));
  assert.equal(res.isError, true);
  assert.match(text(res), /^E_BAD_REQUEST invalid arguments for echo/);
});

test("unknown tool becomes an error result", async () => {
  const res = await new Registry().runTool("ghost", {}, makeCtx("/tmp"));
  assert.equal(res.isError, true);
  assert.match(text(res), /E_NOT_FOUND unknown tool ghost/);
});

test("timeout -> error result 'timed out after Ns' and the tool signal is aborted", async () => {
  let sawAbort = false;
  const r = new Registry().register(
    spec({
      timeoutMs: 200,
      run: (_a, _c, signal) =>
        new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            sawAbort = true;
            resolve("late");
          });
        }),
    }),
  );
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp"));
  assert.equal(res.isError, true);
  assert.equal(text(res), "E_TIMEOUT echo timed out after 0.2s");
  assert.equal(sawAbort, true);
});

test("exceptions become error results, never thrown; ToolError keeps its code", async () => {
  const r = new Registry()
    .register(spec({ name: "throws", run: async () => { throw new Error("kaput"); } }))
    .register(spec({ name: "sync_throws", run: (() => { throw new TypeError("sync"); }) as any }))
    .register(spec({ name: "tool_err", run: async () => { throw new ToolError("E_CONFLICT", "two of them"); } }));
  const a = await r.runTool("throws", { v: "1" }, makeCtx("/tmp"));
  assert.equal(a.isError, true);
  assert.equal(text(a), "E_INTERNAL throws failed: kaput");
  const b = await r.runTool("sync_throws", { v: "1" }, makeCtx("/tmp"));
  assert.match(text(b), /E_INTERNAL sync_throws failed: sync/);
  const c = await r.runTool("tool_err", { v: "1" }, makeCtx("/tmp"));
  assert.equal(text(c), "E_CONFLICT two of them");
});

test("outer abort ends the call with an error result", async () => {
  const r = new Registry().register(spec({ run: (_a, _c, s) => new Promise((res) => s.addEventListener("abort", () => res("x"))) }));
  const ac = new AbortController();
  const p = r.runTool("echo", { v: "x" }, makeCtx("/tmp"), ac.signal);
  setTimeout(() => ac.abort(), 20);
  const res = await p;
  assert.equal(res.isError, true);
  assert.match(text(res), /E_STOPPED/);
});

test("result cap without blob store: cut note says full result not stored", async () => {
  const big = "a".repeat(5000);
  const r = new Registry().register(spec({ maxResultBytes: 300, run: async () => big }));
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp"));
  const t = text(res);
  assert.ok(Buffer.byteLength(t) < 400, `got ${Buffer.byteLength(t)} bytes`);
  assert.match(t, /\[cut: 4700 bytes, full result not stored\]/);
  assert.ok(t.startsWith("a".repeat(200)));
  assert.ok(t.endsWith("a".repeat(100)));
  assert.equal(res.details.cut?.totalBytes, 5000);
});

test("result cap with blobPut: full text stored, note carries the sha", async () => {
  const big = "b".repeat(3000);
  const stored: string[] = [];
  const core = {
    async blobPut(data: string | Uint8Array) {
      stored.push(String(data));
      return { sha256: createHash("sha256").update(String(data)).digest("hex") };
    },
  };
  const r = new Registry().register(spec({ maxResultBytes: 300, run: async () => big }));
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp", { core }));
  const sha = createHash("sha256").update(big).digest("hex");
  assert.equal(stored[0], big);
  assert.match(text(res), new RegExp(`\\[cut: 2700 bytes, full result in blob ${sha}\\]`));
  assert.equal(res.details.cut?.blob, sha);
});

test("result cap: failing blobPut falls back to 'not stored'; error bodies are capped too", async () => {
  const core = { blobPut: async () => { throw new Error("E_UNAVAILABLE"); } };
  const r = new Registry().register(spec({ maxResultBytes: 200, run: async () => { throw new Error("x".repeat(2000)); } }));
  const res = await r.runTool("echo", { v: "x" }, makeCtx("/tmp", { core }));
  assert.equal(res.isError, true);
  assert.match(text(res), /full result not stored/);
  assert.ok(Buffer.byteLength(text(res)) < 300);
});

test("capText never splits a UTF-8 character", async () => {
  const s = "é".repeat(1000); // 2 bytes each
  const r = await capText(s, 101);
  assert.ok(!r.text.includes("�"));
  assert.ok(r.cut);
  assert.equal((await capText("short", 100)).text, "short");
});

test("built-in descriptions and schemas never name tools of other toolsets", () => {
  assert.deepEqual(crossToolsetMentions(builtinTools()), []);
  // the check itself works
  const bad = [spec({ name: "alpha", toolset: "a", description: "use beta first" }), spec({ name: "beta", toolset: "b" })];
  assert.deepEqual(crossToolsetMentions(bad), [{ tool: "alpha", mentions: "beta" }]);
});

test("endSession runs cleanups once", async () => {
  const r = new Registry();
  let n = 0;
  r.session("s1").cleanups.push(() => void n++);
  await r.endSession("s1");
  await r.endSession("s1");
  assert.equal(n, 1);
});

test("timeout message formats whole seconds", async () => {
  const ws = tempDir();
  try {
    const r = new Registry().register(spec({ timeoutMs: 1000, run: () => new Promise(() => {}) }));
    const res = await r.runTool("echo", { v: "x" }, makeCtx(ws));
    assert.equal(text(res), "E_TIMEOUT echo timed out after 1s");
  } finally {
    rmrf(ws);
  }
});

test("R75-4: a tool marked untrusted tags every result it returns, errors included; others carry no tag", async () => {
  const reg = new Registry();
  reg.register(spec({ name: "plain" }));
  reg.register(spec({ name: "from_app", untrusted: true, async run(args: any) { if (args.v === "boom") throw new ToolError("E_X", "bad"); return `data ${args.v}`; } }));
  const ws = tempDir();
  const ctx = { ...makeCtx(ws), toolCallId: "t1" };
  assert.equal((await reg.runTool("from_app", { v: "a" }, ctx)).details.untrusted, true);
  assert.equal((await reg.runTool("from_app", { v: "boom" }, ctx)).details.untrusted, true);
  assert.equal((await reg.runTool("plain", { v: "a" }, ctx)).details.untrusted, undefined);
  rmrf(ws);
});
