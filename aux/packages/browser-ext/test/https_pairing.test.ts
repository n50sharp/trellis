// R35/R36: the extension talks https to every Tailscale address; an old http address upgrades when https answers.
import test from "node:test";
import assert from "node:assert/strict";
import { normalizeNodeOrigin, pairWithNode } from "../src/index.ts";

const ok = () =>
  new Response(JSON.stringify({ session_token: "s", node_id: "ryzen", expires_at: "" }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

test("a bare tailnet host is https, loopback stays http", () => {
  assert.equal(normalizeNodeOrigin("trellis-overlord-ryzen.tail1234.ts.net"), "https://trellis-overlord-ryzen.tail1234.ts.net");
  assert.equal(normalizeNodeOrigin("ryzen:4443"), "https://ryzen:4443");
  assert.equal(normalizeNodeOrigin("127.0.0.1:4480"), "http://127.0.0.1:4480");
  assert.equal(normalizeNodeOrigin("https://x.ts.net"), "https://x.ts.net");
});

test("pairing with an old http address upgrades to https when https answers", async () => {
  const urls: string[] = [];
  const f = (async (u: string | URL | Request) => {
    urls.push(String(u));
    return ok();
  }) as typeof fetch;
  const r = await pairWithNode({ nodeOrigin: "http://trellis-overlord-ryzen:4443", ticket: "t" }, f);
  assert.equal(urls[0], "https://trellis-overlord-ryzen:4443/mission/api/browser/pair");
  assert.equal(r.node_origin, "https://trellis-overlord-ryzen:4443");
});

test("pairing with an old http address falls back to http when https is not served", async () => {
  const urls: string[] = [];
  const f = (async (u: string | URL | Request) => {
    urls.push(String(u));
    if (String(u).startsWith("https:")) throw new TypeError("fetch failed");
    return ok();
  }) as typeof fetch;
  const r = await pairWithNode({ nodeOrigin: "http://ryzen:4443", ticket: "t" }, f);
  assert.deepEqual(urls, ["https://ryzen:4443/mission/api/browser/pair", "http://ryzen:4443/mission/api/browser/pair"]);
  assert.equal(r.node_origin, "http://ryzen:4443");
});

test("loopback http is never upgraded", async () => {
  const urls: string[] = [];
  const f = (async (u: string | URL | Request) => {
    urls.push(String(u));
    return ok();
  }) as typeof fetch;
  await pairWithNode({ nodeOrigin: "http://127.0.0.1:4480", ticket: "t" }, f);
  assert.deepEqual(urls, ["http://127.0.0.1:4480/mission/api/browser/pair"]);
});
