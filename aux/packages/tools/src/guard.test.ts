import { test } from "node:test";
import assert from "node:assert/strict";
import { obj, str, unknown } from "@earendil-works/pi-schema";
import { LoopGuard, canonicalJson } from "./guard.ts";
import { Registry, type ToolSpec } from "./registry.ts";
import { makeCtx, text } from "./testutil.ts";

test("canonicalJson sorts keys at every level", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [1, { z: 1, y: 2 }], c: 2 } }), '{"a":{"c":2,"d":[1,{"y":2,"z":1}]},"b":1}');
  assert.equal(canonicalJson(undefined), "null");
});

test("LoopGuard: 3rd identical call refused, any different call resets", () => {
  const g = new LoopGuard();
  assert.equal(g.check("t", { a: 1, b: 2 }).refuse, false);
  assert.equal(g.check("t", { b: 2, a: 1 }).refuse, false); // same canonical args
  const third = g.check("t", { a: 1, b: 2 });
  assert.equal(third.refuse, true);
  assert.equal(third.refuse && third.notice.kind, "loop");
  assert.equal(g.check("t", { a: 1, b: 2 }).refuse, true); // stays refused while identical
  assert.equal(g.check("t", { a: 2 }).refuse, false); // reset
  assert.equal(g.check("t", { a: 1, b: 2 }).refuse, false);
  assert.equal(g.check("t", { a: 1, b: 2 }).refuse, false);
  assert.equal(g.check("u", { a: 1, b: 2 }).refuse, false); // different tool resets
  assert.throws(() => new LoopGuard(1));
});

test("registry: third identical call is refused with a guard_notice and the tool does not run", async () => {
  let runs = 0;
  const spec: ToolSpec = {
    name: "ping",
    description: "Ping.",
    schema: obj({ host: str(), extra: unknown() }),
    toolset: "t",
    available: () => true,
    timeoutMs: 1000,
    maxResultBytes: 1000,
    parallelSafe: true,
    async run() {
      runs++;
      return "pong";
    },
  };
  const r = new Registry().register(spec);
  const notices: unknown[] = [];
  const ctx = makeCtx("/tmp", { onGuardNotice: (n) => notices.push(n) });
  const args = { host: "a", extra: { x: 1, y: [1, 2] } };
  assert.equal(text(await r.runTool("ping", args, { ...ctx, toolCallId: "1" })), "pong");
  assert.equal(text(await r.runTool("ping", { extra: { y: [1, 2], x: 1 }, host: "a" }, { ...ctx, toolCallId: "2" })), "pong");
  const third = await r.runTool("ping", args, { ...ctx, toolCallId: "3" });
  assert.equal(third.isError, true);
  assert.match(text(third), /^E_CAP_REACHED ping called 3 times in a row with identical arguments/);
  assert.equal(runs, 2);
  assert.deepEqual(notices, [{ kind: "loop", detail: "ping called 3 times in a row with identical arguments; call refused" }]);
  // different call resets; other sessions are independent
  assert.equal(text(await r.runTool("ping", { host: "b", extra: null }, { ...ctx, toolCallId: "4" })), "pong");
  assert.equal(text(await r.runTool("ping", args, { ...ctx, toolCallId: "5" })), "pong");
  const other = { ...ctx, sessionId: "other-session" };
  assert.equal(text(await r.runTool("ping", args, { ...other, toolCallId: "6" })), "pong");
  assert.equal(runs, 5);
});

test("a throwing guard observer does not break the call", async () => {
  const r = new Registry().register({
    name: "x", description: "x", schema: obj({}), toolset: "t", available: () => true,
    timeoutMs: 1000, maxResultBytes: 100, parallelSafe: true, run: async () => "ok",
  });
  const ctx = makeCtx("/tmp", { onGuardNotice: () => { throw new Error("observer"); } });
  await r.runTool("x", {}, ctx);
  await r.runTool("x", {}, ctx);
  const res = await r.runTool("x", {}, ctx);
  assert.equal(res.isError, true);
});
