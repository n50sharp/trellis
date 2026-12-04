// R116: the app's own agent tools as a skill's first way. A small FAKE app (nothing here names a real app) with a same-origin /mcp endpoint.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collectSeed, type SeedItem, type SeedProbe } from "./seed.ts";
import { runToolWay, toolClient, tryTool, type ToolFetch } from "./tool_way.ts";
import type { ToolWay } from "./types.ts";

const ORIGIN = "http://fake.test";

interface Req {
  url: string;
  method: string;
  rpc?: string;
  name?: string;
  headers: Record<string, string>;
}

const TOOLS = [
  { name: "list_orders", description: "List the orders", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {} } },
  { name: "clear_cache", description: "Clear the cache", inputSchema: { type: "object", properties: {} } },
  { name: "delete_order", description: "Delete one order", inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
];

function fakeApp(o: { answer?: (name: string) => { status: number; text: string }; hang?: boolean } = {}) {
  const log: Req[] = [];
  const calls = () => log.filter((r) => r.rpc === "tools/call");
  const f: ToolFetch = async (url, init) => {
    const body = init?.body ? (JSON.parse(init.body) as { method?: string; id?: number; params?: { name?: string } }) : {};
    log.push({ url, method: init?.method ?? "GET", rpc: body.method, name: body.params?.name, headers: init?.headers ?? {} });
    if (o.hang) return new Promise(() => {});
    if (new URL(url).pathname !== "/mcp") return { status: 404, text: "" };
    if (body.method === "tools/list") return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { tools: TOOLS } }) };
    if (body.method === "tools/call") {
      if (o.answer) return o.answer(body.params?.name ?? "");
      const out = body.params?.name === "list_orders" ? [{ id: 1, total: 2 }] : { ok: true };
      return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: JSON.stringify(out) }] } }) };
    }
    return { status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { capabilities: {} } }) };
  };
  return { f, log, calls };
}

async function seedItems(f: ToolFetch): Promise<SeedItem[]> {
  const probe: SeedProbe = {
    origin: ORIGIN,
    facts: async () => ({ url: `${ORIGIN}/`, scripts: [], inlineScripts: [], addressKeys: [], storageKeys: [], globals: [], routes: [] }),
    fetch: async (url, init) => f(url, init),
  };
  return (await collectSeed(probe)).items;
}

const step = (tool: string, kind: "read" | "change", args: Record<string, unknown> = {}) => ({ tool, args, kind });
const way = (tool: string, kind: "read" | "change", endpoint = "/mcp"): ToolWay => ({ via: "mcp", endpoint, steps: [step(tool, kind)] });

test("R116: HEADLINE: the seed finds the app's tools, tryTool reads once, never calls a change, asks about the missing input; runToolWay asks before a change", async () => {
  const app = fakeApp();
  const items = await seedItems(app.f);
  const byTool = (n: string) => items.find((i) => i.tool?.name === n)!;
  assert.ok(byTool("list_orders") && byTool("clear_cache") && byTool("delete_order"), JSON.stringify(items.map((i) => i.name)));
  assert.equal(byTool("list_orders").kind, "read");
  assert.equal(byTool("clear_cache").kind, "change");
  assert.equal(byTool("delete_order").kind, "change");
  assert.equal(app.calls().length, 0, "the seed pass calls no tool");

  const client = toolClient(ORIGIN, app.f);
  const read = await tryTool(client, byTool("list_orders"));
  assert.ok(read.way, read.why);
  assert.equal(read.way.steps[0]!.kind, "read");
  assert.deepEqual(read.data, [{ id: 1, total: 2 }]);
  assert.equal(app.calls().length, 1);

  const change = await tryTool(client, byTool("clear_cache"));
  assert.ok(change.way);
  assert.equal(change.way.steps[0]!.kind, "change");
  assert.equal(app.calls().length, 1, "a change tool is never called while exploring");

  const del = await tryTool(client, byTool("delete_order"));
  assert.equal(del.way, undefined);
  assert.match(del.why ?? "", /id/);
  assert.equal(app.calls().length, 1);

  // running
  const before = app.calls().length;
  let asked = 0;
  const r1 = await runToolWay(read.way, { client, approve: async () => (asked++, true) });
  assert.equal(r1.status, "done");
  assert.equal(asked, 0, "a read runs without asking");
  assert.equal(app.calls().length, before + 1);

  const r2 = await runToolWay(change.way, { client });
  assert.equal(r2.status, "declined");
  assert.equal(app.calls().length, before + 1);

  const r3 = await runToolWay(change.way, { client, approve: async () => false });
  assert.equal(r3.status, "declined");
  assert.equal(app.calls().length, before + 1);

  const r4 = await runToolWay(change.way, { client, approve: async () => true });
  assert.equal(r4.status, "done");
  assert.equal(app.calls().length, before + 2);
});

test("R116: toolClient refuses an endpoint on another origin; the fetcher is never called", async () => {
  const app = fakeApp();
  const client = toolClient(ORIGIN, app.f);
  const r = await client.call({ via: "mcp", endpoint: "http://other.test/mcp" }, step("list_orders", "read"));
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /own site/);
  assert.equal(app.log.length, 0);
});

test("R116: toolClient never calls a tool named like a password or token, never sends such an argument, refuses big arguments", async () => {
  const app = fakeApp();
  const client = toolClient(ORIGIN, app.f);
  const a = await client.call(way("get_token", "read"), step("get_token", "read"));
  assert.equal(a.ok, false);
  const b = await client.call(way("list_orders", "read"), step("list_orders", "read", { password: "x" }));
  assert.equal(b.ok, false);
  const c = await client.call(way("list_orders", "read"), step("list_orders", "read", { q: "x".repeat(4001) }));
  assert.equal(c.ok, false);
  assert.match(c.error ?? "", /big/);
  assert.equal(app.log.length, 0);
});

test("R116: a fetcher that never answers times out in plain words", async () => {
  const app = fakeApp({ hang: true });
  const client = toolClient(ORIGIN, app.f, { timeoutMs: 30 });
  const r = await client.call(way("list_orders", "read"), step("list_orders", "read"));
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /did not answer/);
});

test("R116: a huge answer is cut at maxChars", async () => {
  const big = "y".repeat(5000);
  const app = fakeApp({ answer: (n) => ({ status: 200, text: JSON.stringify({ jsonrpc: "2.0", id: 2, result: { content: [{ type: "text", text: big }] } }) }) });
  const client = toolClient(ORIGIN, app.f, { maxChars: 200 });
  const r = await client.call(way("list_orders", "read"), step("list_orders", "read"));
  assert.equal(r.ok, true);
  assert.ok((r.text ?? "").length <= 201, String((r.text ?? "").length));
  assert.ok(JSON.stringify(r.data).length <= 205);
});

test("R116: a 401 gives words about sign-in", async () => {
  const app = fakeApp({ answer: () => ({ status: 401, text: "" }) });
  const client = toolClient(ORIGIN, app.f);
  const r = await client.call(way("list_orders", "read"), step("list_orders", "read"));
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /sign-in/);
});

test("R116: the fetcher never receives a Cookie or Authorization header", async () => {
  const app = fakeApp();
  const client = toolClient(ORIGIN, app.f);
  await client.call(way("list_orders", "read"), step("list_orders", "read"));
  assert.ok(app.log.length >= 3);
  for (const r of app.log) {
    for (const k of Object.keys(r.headers)) assert.ok(!/^(cookie|authorization)$/i.test(k), k);
  }
});
