// R75-2: the Learn API network capture over a real CdpClient (NUL-framed JSON over streams) against a scripted fake
// browser: a fixture page that makes 3 JSON calls plus assets, analytics, a cross-site call and a non-JSON answer.
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";

import { CdpClient } from "./cdp.ts";
import { looksSecret, maskBody, maskHeaders, maskUrl, NetCapture, requestNoise, SEED_PROBE_HEADER, sameSite, siteOf, trimJsonBody } from "./netcapture.ts";
import { seedFetchExpression } from "./seed_probe.ts";

interface Body {
  body: string;
  base64Encoded?: boolean;
}

/** A fake browser on the far end of the pipe: answers Network.* commands, and lets the test emit events. */
function fakeBrowser() {
  const toBrowser = new PassThrough();
  const toClient = new PassThrough();
  const client = new CdpClient({ readable: toClient, writable: toBrowser }, { defaultTimeoutMs: 1000 });
  const calls: string[] = [];
  const bodies = new Map<string, Body>();
  const posts = new Map<string, string>();
  let buf = Buffer.alloc(0);
  toBrowser.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const i = buf.indexOf(0);
      if (i < 0) break;
      const msg = JSON.parse(buf.subarray(0, i).toString("utf8")) as { id: number; method: string; params?: { requestId?: string } };
      buf = buf.subarray(i + 1);
      calls.push(msg.method);
      let result: unknown = {};
      let error: unknown;
      if (msg.method === "Network.getResponseBody") {
        const b = bodies.get(msg.params?.requestId ?? "");
        if (b) result = b;
        else error = { code: -32000, message: "No resource with given identifier found" };
      } else if (msg.method === "Network.getRequestPostData") result = { postData: posts.get(msg.params?.requestId ?? "") ?? "" };
      toClient.write(`${JSON.stringify({ id: msg.id, ...(error ? { error } : { result }) })}\0`);
    }
  });
  const emit = (method: string, params: Record<string, unknown>): void => void toClient.write(`${JSON.stringify({ method, params })}\0`);
  let seq = 0;
  /** One request the page makes: request, response, finished. */
  const request = (o: { type: string; url: string; method?: string; headers?: Record<string, string>; postData?: string; status?: number; mime?: string; body?: string; fail?: boolean }): string => {
    const id = `r${++seq}`;
    emit("Network.requestWillBeSent", { requestId: id, type: o.type, request: { url: o.url, method: o.method ?? "GET", headers: o.headers ?? {}, ...(o.postData ? { postData: o.postData, hasPostData: true } : {}) } });
    if (o.fail) {
      emit("Network.loadingFailed", { requestId: id, errorText: "net::ERR_FAILED" });
      return id;
    }
    emit("Network.responseReceived", { requestId: id, type: o.type, response: { url: o.url, status: o.status ?? 200, mimeType: o.mime ?? "application/json", headers: { "content-type": o.mime ?? "application/json", "set-cookie": "sid=abc123" } } });
    if (o.body !== undefined) bodies.set(id, { body: o.body });
    emit("Network.loadingFinished", { requestId: id, encodedDataLength: (o.body ?? "").length });
    return id;
  };
  return { client, calls, request, emit, posts, bodies };
}

const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));
const ORIGIN = "https://app.shop.test";

describe("netcapture", () => {
  test("fixture page: start -> 3 XHR kept, assets / analytics / cross-site / non-JSON dropped, stop ends it", async () => {
    const b = fakeBrowser();
    const cap = new NetCapture(b.client, { origin: ORIGIN });
    assert.equal(cap.active, false);
    await cap.start();
    assert.equal(cap.active, true);
    assert.ok(b.calls.includes("Network.enable"));

    b.request({ type: "Document", url: `${ORIGIN}/orders`, mime: "text/html", body: "<html></html>" });
    b.request({ type: "Script", url: `${ORIGIN}/static/app.js`, mime: "application/javascript", body: "var a=1" });
    b.request({ type: "Image", url: `${ORIGIN}/logo.png`, mime: "image/png", body: "x" });
    b.request({ type: "Stylesheet", url: `${ORIGIN}/app.css`, mime: "text/css", body: "a{}" });
    b.request({ type: "XHR", url: "https://www.google-analytics.com/collect?v=1", mime: "image/gif", body: "" });
    b.request({ type: "Fetch", url: "https://api.other.example/v1/x", body: "{\"a\":1}" });
    b.request({ type: "XHR", url: `${ORIGIN}/api/ping`, mime: "text/plain", body: "ok" });
    b.request({ type: "XHR", url: `${ORIGIN}/api/gone`, fail: true });
    // the three data calls
    b.request({ type: "XHR", url: `${ORIGIN}/api/orders?status=open&limit=20`, headers: { Cookie: "sid=abc123", "X-Requested-With": "XMLHttpRequest" }, body: JSON.stringify({ orders: [{ id: "o-1001", total: 12.5 }] }) });
    b.request({ type: "XHR", url: `${ORIGIN}/api/orders?status=shipped&limit=20`, body: JSON.stringify({ orders: [{ id: "o-0999", total: 8 }] }) });
    b.request({
      type: "Fetch",
      url: `${ORIGIN}/graphql`,
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer abcdef0123456789abcdef" },
      postData: JSON.stringify({ operationName: "OrderList", query: "query OrderList { orders { id } }", variables: { token: "tok_live_1234567890abcdef" } }),
      body: JSON.stringify({ data: { orders: [{ id: "o-1001" }] } }),
    });
    await settle();

    const out = await cap.stop();
    assert.equal(cap.active, false);
    assert.ok(b.calls.includes("Network.disable"));
    assert.equal(out.calls.length, 3, JSON.stringify(out.dropped));
    assert.deepEqual(out.calls.map((c) => c.path), ["/api/orders", "/api/orders", "/graphql"]);
    assert.equal(out.seen, 11);
    assert.deepEqual(out.dropped, { asset: 3, analytics: 1, cross_site: 1, not_json: 1, not_data: 1, failed: 1, over_cap: 0 });
    const [c1, , g] = out.calls as [(typeof out.calls)[number], unknown, (typeof out.calls)[number]];
    assert.equal(c1.write, false);
    assert.equal(c1.request.headers["cookie"], "[masked]");
    assert.equal(c1.request.headers["x-requested-with"], "XMLHttpRequest");
    assert.equal(c1.response.headers["set-cookie"], "[masked]");
    assert.match(c1.response.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(JSON.parse(c1.response.body), { orders: [{ id: "o-1001", total: 12.5 }] });
    // GraphQL: a query is a read; the bearer header and the token variable are masked
    assert.equal(g.graphql?.operation, "OrderList");
    assert.equal(g.graphql?.query_kind, "query");
    assert.equal(g.write, false);
    assert.equal(g.request.headers["authorization"], "[masked]");
    assert.ok(!JSON.stringify(out).includes("tok_live_1234567890abcdef"));
    assert.ok(!JSON.stringify(out).includes("abc123"));
    assert.ok(g.request.body_sha256);
  });

  test("a call made after stop is not captured, and Network is off", async () => {
    const b = fakeBrowser();
    const cap = new NetCapture(b.client, { origin: ORIGIN });
    await cap.start();
    const out = await cap.stop();
    b.request({ type: "XHR", url: `${ORIGIN}/api/late`, body: "{}" });
    await settle();
    assert.equal(out.calls.length, 0);
    assert.equal(cap.counts().kept, 0);
    assert.equal(b.calls.at(-1), "Network.disable");
  });

  test("a write is kept but flagged; a GraphQL mutation is a write", async () => {
    const b = fakeBrowser();
    const cap = new NetCapture(b.client, { origin: ORIGIN });
    await cap.start();
    b.request({ type: "XHR", url: `${ORIGIN}/api/orders/1`, method: "DELETE", body: "{\"ok\":true}" });
    b.request({ type: "Fetch", url: `${ORIGIN}/graphql`, method: "POST", postData: JSON.stringify({ query: "mutation Cancel { cancel(id: 1) }" }), body: "{\"data\":{}}" });
    await settle();
    const out = await cap.stop();
    assert.deepEqual(out.calls.map((c) => c.write), [true, true]);
    assert.equal(cap.counts().writes, 2);
  });

  test("subdomains of the app's site are the same site; the cap and the body limit hold; a body evicted is a drop", async () => {
    const b = fakeBrowser();
    const seen: number[] = [];
    const cap = new NetCapture(b.client, { origin: ORIGIN, maxCalls: 2, maxBodyBytes: 20, onCall: (c) => seen.push(c.n) });
    await cap.start();
    b.request({ type: "XHR", url: "https://api.shop.test/v2/items", body: JSON.stringify({ items: ["aaaaaaaaaaaaaaaaaaaa", "bbbbbbbbbbbbbbbbbbbb"] }) });
    b.request({ type: "XHR", url: `${ORIGIN}/api/b`, body: "{\"b\":1}" });
    b.request({ type: "XHR", url: `${ORIGIN}/api/c`, body: "{\"c\":1}" });
    await settle();
    const out = await cap.stop();
    assert.equal(out.calls.length, 2);
    assert.equal(out.dropped.over_cap, 1);
    assert.equal(out.calls[0]!.response.truncated, true);
    assert.ok(Buffer.byteLength(out.calls[0]!.response.body) <= 20);
    assert.deepEqual(seen, [1, 2]);

    const b2 = fakeBrowser();
    const cap2 = new NetCapture(b2.client, { origin: ORIGIN });
    await cap2.start();
    const id = b2.request({ type: "XHR", url: `${ORIGIN}/api/x` });
    assert.ok(id);
    await settle();
    assert.equal((await cap2.stop()).dropped.failed, 1);
  });

  test("a redirect's first leg is not the call", async () => {
    const b = fakeBrowser();
    const cap = new NetCapture(b.client, { origin: ORIGIN });
    await cap.start();
    b.emit("Network.requestWillBeSent", { requestId: "rr", type: "XHR", request: { url: `${ORIGIN}/api/old`, method: "GET", headers: {} } });
    b.emit("Network.requestWillBeSent", { requestId: "rr", type: "XHR", redirectResponse: { status: 302 }, request: { url: `${ORIGIN}/api/new`, method: "GET", headers: {} } });
    b.emit("Network.responseReceived", { requestId: "rr", response: { status: 200, mimeType: "application/json", headers: {} } });
    b.bodies.set("rr", { body: "{\"new\":true}" });
    b.emit("Network.loadingFinished", { requestId: "rr", encodedDataLength: 13 });
    await settle();
    const out = await cap.stop();
    assert.deepEqual(out.calls.map((c) => c.path), ["/api/new"]);
  });
});

describe("filter and masking helpers", () => {
  test("requestNoise follows API-Anything's rules", () => {
    assert.equal(requestNoise("Script", "GET", "https://a.test/x.js"), "asset");
    assert.equal(requestNoise("Preflight", "OPTIONS", "https://a.test/api"), "asset");
    assert.equal(requestNoise("XHR", "GET", "https://www.googletagmanager.com/gtm.js"), "analytics");
    assert.equal(requestNoise("XHR", "POST", "https://a.test/telemetry"), "analytics");
    assert.equal(requestNoise("Document", "GET", "https://a.test/repos/chart.js"), "asset");
    assert.equal(requestNoise("Document", "GET", "https://a.test/orders"), "not_data");
    assert.equal(requestNoise("XHR", "GET", "https://a.test/repos/chart.js"), undefined); // a scripted call is data even if the path ends in .js
    assert.equal(requestNoise("Fetch", "GET", "ws://a.test/socket"), "not_data");
  });

  test("siteOf / sameSite", () => {
    assert.equal(siteOf("api.shop.test"), "shop.test");
    assert.equal(siteOf("x.example.co.uk"), "example.co.uk");
    assert.equal(siteOf("127.0.0.1"), "127.0.0.1");
    assert.equal(siteOf("localhost"), "localhost");
    assert.ok(sameSite("a.shop.test", "b.shop.test"));
    assert.ok(!sameSite("shop.test", "shop.evil.test"));
  });

  test("masking: keys, values, urls, headers, forms", () => {
    assert.equal(maskBody(JSON.stringify({ user: "ann", password: "hunter2", nested: { api_key: "k", id: "550e8400-e29b-41d4-a716-446655440000" }, jwt: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc" })), JSON.stringify({ user: "ann", password: "[masked]", nested: { api_key: "[masked]", id: "550e8400-e29b-41d4-a716-446655440000" }, jwt: "[masked]" }));
    assert.equal(maskBody("q=cats&csrf_token=zzz", "application/x-www-form-urlencoded"), "q=cats&csrf_token=[masked]");
    assert.equal(maskUrl("https://u:p@a.test/x?q=1&access_token=abc#frag"), "https://a.test/x?q=1&access_token=[masked]");
    assert.equal(maskHeaders({ Cookie: "a=b", Accept: "application/json", "X-CSRF-Token": "t" })["cookie"], "[masked]");
    assert.equal(maskHeaders({ Accept: "application/json" })["accept"], "application/json");
    assert.ok(looksSecret("AKIAIOSFODNN7EXAMPLE"));
    assert.ok(looksSecret("4111 1111 1111 1111"));
    assert.ok(!looksSecret("o-1001"));
  });
});

describe("netcapture: Kheira's own seed read (R115 fix of the R114 review)", () => {
  test("a request the app-reading probe makes in the page is never kept as a data call, and not counted as the session's traffic", async () => {
    const b = fakeBrowser();
    const cap = new NetCapture(b.client, { origin: ORIGIN });
    await cap.start();
    // the probe's own requests: the tool-list handshake, an API description, a script (all tagged by seedFetchExpression)
    b.request({ type: "Fetch", url: `${ORIGIN}/mcp`, method: "POST", headers: { "Content-Type": "application/json", [SEED_PROBE_HEADER]: "1" }, postData: '{"jsonrpc":"2.0","id":2,"method":"tools/list"}', body: JSON.stringify({ result: { tools: [{ name: "list_orders" }] } }) });
    b.request({ type: "Fetch", url: `${ORIGIN}/openapi.json`, headers: { "x-kheira-seed-read": "1" }, body: JSON.stringify({ openapi: "3.0.0", paths: {} }) });
    // the app's own call is still kept
    b.request({ type: "XHR", url: `${ORIGIN}/api/orders?status=open`, body: JSON.stringify({ orders: [{ id: "o-1" }] }) });
    await settle();
    const out = await cap.stop();
    assert.deepEqual(out.calls.map((c) => c.path), ["/api/orders"]);
    assert.equal(out.seen, 1, "the probe's requests are not the session's traffic");
  });

  test("the probe's fetch expression carries the tag, so the capture can tell it apart", () => {
    const e = seedFetchExpression(`${ORIGIN}/mcp`, { method: "POST", body: '{"method":"tools/list"}', headers: { Accept: "application/json" } }, 1000, 1000);
    assert.ok(e.toLowerCase().includes(SEED_PROBE_HEADER), "the header is set on every probe request");
    assert.ok(e.includes("Accept"), "the caller's own headers stay");
  });
});

describe("netcapture: R117 trimJsonBody and approveHost", () => {
  test("trimJsonBody trims a large JSON array to valid JSON keeping a sample + all fields", () => {
    const big = JSON.stringify(
      Array.from({ length: 50 }, (_, i) => ({ id: i, name: `item-${i}`, detail: "x".repeat(50) })),
    );
    const trimmed = trimJsonBody(big, 400);
    assert.equal(trimmed.cut, true);
    assert.ok(Buffer.byteLength(trimmed.text, "utf8") <= 400);
    const parsed = JSON.parse(trimmed.text) as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(parsed) && parsed.length >= 1 && parsed.length < 50);
    assert.deepEqual(Object.keys(parsed[0]!).sort(), ["detail", "id", "name"]);
  });

  test("approveHost allows approved GET cross-site JSON calls and drops denied or POST cross-site calls", async () => {
    const b = fakeBrowser();
    const cap = new NetCapture(b.client, {
      origin: ORIGIN,
      approveHost: ({ host }) => host === "feed.public.test",
    });
    await cap.start();
    b.request({ type: "Fetch", url: "https://feed.public.test/data.json", method: "GET", body: JSON.stringify({ items: [1, 2] }) });
    b.request({ type: "Fetch", url: "https://denied.other.test/data.json", method: "GET", body: JSON.stringify({ items: [3] }) });
    b.request({ type: "Fetch", url: "https://feed.public.test/submit", method: "POST", postData: '{"x":1}', body: JSON.stringify({ ok: true }) });
    await settle();
    const out = await cap.stop();
    assert.deepEqual(out.calls.map((c) => c.host), ["feed.public.test"]);
    assert.equal(out.dropped.cross_site, 2);
  });
});
