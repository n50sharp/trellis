import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { harness, text } from "./testutil.ts";
import { htmlToText } from "./web.ts";
import type { AgentFetch } from "./registry.ts";

// Any use of the global fetch fails the suite.
const realFetch = globalThis.fetch;
let globalCalls = 0;
before(() => {
  globalThis.fetch = (async () => {
    globalCalls++;
    throw new Error("global fetch must never be used");
  }) as typeof fetch;
});
after(() => {
  globalThis.fetch = realFetch;
  assert.equal(globalCalls, 0);
});

function fakeFetch(body: string, contentType: string, status = 200) {
  const calls: { url: string; method: string; signal?: AbortSignal }[] = [];
  const f: AgentFetch = async (url, init) => {
    calls.push({ url, method: init.method, signal: init.signal });
    return { status, headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? contentType : null) }, text: async () => body };
  };
  return { f, calls };
}

test("web_fetch: GET through ctx.fetch, HTML stripped to text", async () => {
  const { f, calls } = fakeFetch(
    "<!doctype html><html><head><title>Hi &amp; bye</title><style>p{}</style><script>alert(1)</script></head>" +
      "<body><h1>Title</h1><p>One&nbsp;two &lt;three&gt; &#169; &#x41;</p><!-- c --><ul><li>a</li><li>b</li></ul></body></html>",
    "text/html; charset=utf-8",
  );
  const h = harness({ fetch: f });
  try {
    const r = await h.call("web_fetch", { url: "https://example.test/page" });
    assert.notEqual(r.isError, true, text(r));
    assert.deepEqual(calls.map((c) => [c.url, c.method]), [["https://example.test/page", "GET"]]);
    assert.ok(calls[0]!.signal instanceof AbortSignal);
    const t = text(r);
    assert.match(t, /^HTTP 200 text\/html; charset=utf-8\n\nHi & bye\n\nTitle\n\nOne two <three> © A\n\n- a\n- b$/);
    assert.doesNotMatch(t, /alert|p\{\}/);
    assert.equal(globalCalls, 0);
  } finally {
    await h.done();
  }
});

test("web_fetch: plain text passes through; HTTP errors are error results; bad URLs refused", async () => {
  const { f, calls } = fakeFetch('{"ok":true}', "application/json", 404);
  const h = harness({ fetch: f });
  try {
    const r = await h.call("web_fetch", { url: "http://example.test/x.json" });
    assert.equal(r.isError, true);
    assert.equal(text(r), 'HTTP 404 application/json\n\n{"ok":true}');
    assert.match(text(await h.call("web_fetch", { url: "file:///etc/passwd" })), /only http and https/);
    assert.match(text(await h.call("web_fetch", { url: "not a url" })), /not a URL/);
    assert.equal(calls.length, 1);
  } finally {
    await h.done();
  }
});

test("web_fetch is hidden without ctx.fetch and never falls back to the global fetch", async () => {
  const h = harness();
  try {
    const tools = await h.reg.toAgentTools(h.ctx);
    assert.equal(tools.some((t) => t.name === "web_fetch"), false);
    const av = await h.reg.availability(h.ctx);
    assert.deepEqual(av.hidden, [{ name: "web_fetch", reason: "no agent fetch configured" }]);
    const r = await h.call("web_fetch", { url: "https://example.test/" });
    assert.equal(r.isError, true);
    assert.match(text(r), /^E_UNAVAILABLE/);
    assert.equal(globalCalls, 0);
  } finally {
    await h.done();
  }
});

test("htmlToText keeps unknown entities and handles numeric ones", () => {
  assert.equal(htmlToText("<p>a &bogus; b &#38; c</p>"), "a &bogus; b & c");
});
