// R114: the page side of the feature seed list. The expressions are run for real (node:vm) against a small fake page: they must name the
// address keys, saved-state names, scripts, routes and page functions, and never invoke a getter, change the page or return a value.
import assert from "node:assert/strict";
import vm from "node:vm";
import { test } from "node:test";
import { cdpSeedProbe, seedFactsExpression, seedFetchExpression } from "./seed_probe.ts";

function fakePage(extra: Record<string, unknown> = {}) {
  const calls: string[] = [];
  const sandbox: Record<string, unknown> = {
    location: { href: "http://fake.test/?layer=flights&token=SECRETVALUE#zoom=3&mode=a", search: "?layer=flights&token=SECRETVALUE", hash: "#zoom=3&mode=a", origin: "http://fake.test" },
    document: {
      scripts: [
        { src: "http://fake.test/app.js", textContent: "" },
        { src: "https://cdn.other.test/lib.js", textContent: "" },
        { src: "", textContent: "window.x=1; params.get('inline')" },
      ],
    },
    localStorage: { length: 2, key: (i: number) => ["lastView", "auth_token"][i], getItem: () => { calls.push("getItem"); return "VALUE"; } },
    sessionStorage: { length: 0, key: () => null, getItem: () => null },
    performance: {
      getEntriesByType: () => [
        { name: "http://fake.test/api/flights/near?token=abc", initiatorType: "fetch" },
        { name: "http://fake.test/logo.png", initiatorType: "img" },
        { name: "https://other.test/api/x", initiatorType: "fetch" },
      ],
    },
    ...extra,
  };
  sandbox["window"] = sandbox;
  // a page object with a script-only action, and a getter that must never run
  const fakeApp = { zoomTo() { return 1; }, getZoom() { return 2; }, notAFunction: 3 };
  sandbox["fakeApp"] = fakeApp;
  Object.defineProperty(sandbox, "trap", { get() { calls.push("getter ran"); return {}; }, enumerable: true, configurable: true });
  const ctx = vm.createContext(sandbox);
  return { ctx, calls, sandbox };
}

test("R114: the facts expression reads names only: address keys, saved-state names, scripts, routes and page functions", () => {
  const { ctx, calls } = fakePage();
  const out = JSON.parse(String(vm.runInContext(seedFactsExpression(), ctx))) as Record<string, any>;
  assert.deepEqual([...out.addressKeys].sort(), ["layer", "mode", "token", "zoom"]);
  assert.deepEqual([...out.storageKeys].sort(), ["auth_token", "lastView"]);
  assert.deepEqual(out.scripts, ["http://fake.test/app.js", "https://cdn.other.test/lib.js"]);
  assert.equal(out.inlineScripts.length, 1);
  assert.deepEqual(out.routes, ["http://fake.test/api/flights/near", "https://other.test/api/x"]);
  const g = (out.globals as Array<{ name: string; members: string[] }>).find((x) => x.name === "fakeApp");
  assert.deepEqual(g?.members.sort(), ["getZoom", "zoomTo"]);
  // no value is read: the saved-state getItem and the getter on the page were never run
  assert.deepEqual(calls, []);
  assert.ok(!JSON.stringify(out).includes("SECRETVALUE"));
  assert.ok(!JSON.stringify(out).includes("VALUE\""));
});

test("R114: the facts expression survives a page whose parts throw", () => {
  const { ctx } = fakePage({
    localStorage: { get length(): number { throw new Error("blocked"); } },
    performance: { getEntriesByType: () => { throw new Error("no"); } },
  });
  const out = JSON.parse(String(vm.runInContext(seedFactsExpression(), ctx))) as Record<string, any>;
  assert.deepEqual(out.storageKeys, []);
  assert.deepEqual(out.routes, []);
  assert.ok(out.addressKeys.length > 0);
});

test("R114: the fetch expression stays on the page's own site, cuts the text and returns only status, text and the session header name it needs", async () => {
  const seen: Array<{ url: string; init: Record<string, any> }> = [];
  const mk = (text: string) => async (url: string, init: Record<string, any>) => {
    seen.push({ url, init });
    return { status: 200, text: async () => text, headers: { get: (h: string) => (h.toLowerCase() === "mcp-session-id" ? "sess1" : null) } };
  };
  const base = { location: { href: "http://fake.test/app", origin: "http://fake.test" }, AbortSignal, URL };
  const ok = (await vm.runInContext(seedFetchExpression("/mcp", { method: "POST", body: "{}", headers: { "Content-Type": "application/json" } }, 10, 1000), vm.createContext({ ...base, fetch: mk("x".repeat(50)) }))) as { status: number; text: string; headers: Record<string, string> };
  assert.equal(ok.status, 200);
  assert.equal(ok.text.length, 10);
  assert.equal(ok.headers["mcp-session-id"], "sess1");
  assert.equal(seen[0]!.url, "http://fake.test/mcp");
  assert.equal(seen[0]!.init.method, "POST");
  // another site is refused inside the page too
  const none = await vm.runInContext(seedFetchExpression("https://other.test/x", {}, 10, 1000), vm.createContext({ ...base, fetch: mk("y") }));
  assert.equal(none, null);
  assert.equal(seen.length, 1);
  // a failing fetch resolves null, never throws
  const bad = await vm.runInContext(seedFetchExpression("/a", {}, 10, 1000), vm.createContext({ ...base, fetch: async () => { throw new Error("offline"); } }));
  assert.equal(bad, null);
});

test("R114: cdpSeedProbe sends read-only Runtime.evaluate calls and turns the answers into PageFacts and a bounded fetch", async () => {
  const sent: Array<{ method: string; params: Record<string, any> }> = [];
  const facts = { url: "http://fake.test/", scripts: ["/a.js"], inlineScripts: [], addressKeys: ["k"], storageKeys: [], globals: [], routes: [] };
  const session = {
    send: async (method: string, params?: Record<string, unknown>) => {
      sent.push({ method, params: (params ?? {}) as Record<string, any> });
      const e = String(params?.["expression"] ?? "");
      return { result: { value: e.includes("getEntriesByType") ? JSON.stringify(facts) : { status: 201, text: "hello", headers: {} } } };
    },
  };
  const p = cdpSeedProbe(session, "http://fake.test");
  assert.equal(p.origin, "http://fake.test");
  assert.deepEqual((await p.facts()).addressKeys, ["k"]);
  const r = await p.fetch("http://fake.test/openapi.json");
  assert.deepEqual(r, { status: 201, text: "hello", headers: {} });
  assert.ok(sent.every((s) => s.method === "Runtime.evaluate" && s.params["returnByValue"] === true));
  // an address on another site is not even sent
  assert.equal(await p.fetch("https://other.test/x"), undefined);
  assert.equal(sent.length, 2);
  // a POST that is not the tool-list handshake is never sent
  assert.equal(await p.fetch("/api/save", { method: "POST", body: '{"delete":1}' }), undefined);
  assert.equal(await p.fetch("/mcp", { method: "POST", body: '{"method":"tools/call"}' }), undefined);
  assert.equal(sent.length, 2);
  // an error from the page reads as no answer
  const dead = cdpSeedProbe({ send: async () => { throw new Error("detached"); } }, "http://fake.test");
  assert.equal(await dead.fetch("/x"), undefined);
  await assert.rejects(dead.facts());
});
