// R116: cdpToolFetch sends only the tool handshake and tools/call, to its own origin, with no sign-in. A FAKE page; no real app.
import assert from "node:assert/strict";
import { test } from "node:test";
import { cdpToolFetch, seedFetchExpression } from "./seed_probe.ts";

const ORIGIN = "http://fake.test:8080";

function session(value: unknown, opts: { throws?: boolean } = {}) {
  const sent: Array<{ method: string; expression: string }> = [];
  return {
    sent,
    send: async (method: string, params?: Record<string, unknown>): Promise<unknown> => {
      sent.push({ method, expression: String(params?.["expression"] ?? "") });
      if (opts.throws) throw new Error("page gone");
      return { result: { value } };
    },
  };
}

const rpc = (method: string) => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} });

test("R116: cdpToolFetch sends a GET and the POST bodies initialize, notifications/initialized and tools/call", async () => {
  const s = session({ status: 200, text: "ok", headers: { "mcp-session-id": "abc" } });
  const f = cdpToolFetch(s, ORIGIN);
  const g = await f(`${ORIGIN}/mcp`);
  assert.deepEqual(g, { status: 200, text: "ok", headers: { "mcp-session-id": "abc" } });
  for (const m of ["initialize", "notifications/initialized", "tools/call"]) {
    const r = await f(`${ORIGIN}/mcp`, { method: "POST", body: rpc(m) });
    assert.equal(r?.status, 200, m);
  }
  assert.equal(s.sent.length, 4);
  assert.ok(s.sent.every((x) => x.method === "Runtime.evaluate"));
  assert.ok(s.sent[3]!.expression.includes("tools/call"));
});

test("R116: cdpToolFetch refuses tools/list, any other method and another origin: the session is never used", async () => {
  const s = session({ status: 200, text: "ok" });
  const f = cdpToolFetch(s, ORIGIN);
  for (const m of ["tools/list", "resources/read", "prompts/get", "foo"]) {
    assert.equal(await f(`${ORIGIN}/mcp`, { method: "POST", body: rpc(m) }), undefined, m);
  }
  assert.equal(await f(`${ORIGIN}/mcp`, { method: "POST", body: "not json" }), undefined);
  assert.equal(await f(`${ORIGIN}/mcp`, { method: "POST" }), undefined);
  assert.equal(await f("http://other.test/mcp", { method: "POST", body: rpc("tools/call") }), undefined);
  assert.equal(await f("http://other.test/x"), undefined);
  assert.equal(s.sent.length, 0);
});

test("R116: the expression cdpToolFetch evaluates sends no sign-in (credentials omit); the probe default stays same-origin", async () => {
  const s = session({ status: 200, text: "ok" });
  await cdpToolFetch(s, ORIGIN)(`${ORIGIN}/mcp`, { method: "POST", body: rpc("tools/call") });
  assert.ok(s.sent[0]!.expression.includes('credentials: "omit"'));
  assert.ok(!s.sent[0]!.expression.includes("same-origin\","));
  assert.ok(seedFetchExpression("/x", {}, 100, 100, "omit").includes('"omit"'));
  const def = seedFetchExpression("/x", {}, 100, 100);
  assert.ok(def.includes('credentials: "same-origin"'));
  assert.ok(!def.includes('"omit"'));
});

test("R116: a null, malformed or failed evaluate gives undefined", async () => {
  assert.equal(await cdpToolFetch(session(null), ORIGIN)(`${ORIGIN}/mcp`), undefined);
  assert.equal(await cdpToolFetch(session({ status: "x", text: 1 }), ORIGIN)(`${ORIGIN}/mcp`), undefined);
  assert.equal(await cdpToolFetch(session({ status: 200, text: "ok" }, { throws: true }), ORIGIN)(`${ORIGIN}/mcp`), undefined);
  const refused = { send: async () => ({ exceptionDetails: { text: "boom" } }) };
  assert.equal(await cdpToolFetch(refused, ORIGIN)(`${ORIGIN}/mcp`), undefined);
});
