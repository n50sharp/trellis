// R27: the live model list for a provider (GET /v1/models through the core egress), cached, with fallbacks.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createModelsCatalog, egressModelsGet, parseModelsResponse } from "./models_catalog.ts";

const KEY = "sk-nous-SECRET-KEY-123";
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "r27-"));

const LIVE = {
  object: "list",
  data: [
    { id: "deepseek/deepseek-v4-flash-0731", context_length: 262144 },
    { id: "nousresearch/hermes-4-70b", name: "Hermes 4 70B", context_window: 131072, max_output_tokens: 16384 },
    { id: "zz/no-limits" },
  ],
};

test("parseModelsResponse keeps context_window / max_output when returned and never guesses", () => {
  const m = parseModelsResponse(LIVE);
  assert.deepEqual(m.map((x) => x.id), ["deepseek/deepseek-v4-flash-0731", "nousresearch/hermes-4-70b", "zz/no-limits"]);
  assert.equal(m[0]!.context_window, 262144);
  assert.equal(m[0]!.max_output, undefined);
  assert.equal(m[1]!.label, "Hermes 4 70B");
  assert.equal(m[1]!.context_window, 131072);
  assert.equal(m[1]!.max_output, 16384);
  assert.equal("context_window" in m[2]!, false);
  assert.equal(m[2]!.label, "zz/no-limits");
  assert.deepEqual(parseModelsResponse({ data: "x" }), []);
  assert.deepEqual(parseModelsResponse(null), []);
});

test("a fake /models response fills the list (live), is cached for an hour, and refresh refetches", async () => {
  let n = 0;
  let t = 1_000_000;
  const cat = createModelsCatalog({ now: () => new Date(t), get: async () => (n++, { status: 200, body: JSON.stringify(LIVE) }) });
  const a = await cat.list("nous");
  assert.equal(a.source, "live");
  assert.equal(a.models.length, 3);
  const b = await cat.list("nous");
  assert.equal(b.source, "cache");
  assert.equal(n, 1);
  t += 61 * 60_000;
  await cat.list("nous");
  assert.equal(n, 2, "expired after an hour");
  const c = await cat.list("nous", { refresh: true });
  assert.equal(c.source, "live");
  assert.equal(n, 3);
});

test("failure falls back to the built-in list with a plain message, then to the cached list", async () => {
  let fail = true;
  const dir = tmp();
  let t = 5_000_000;
  const cat = createModelsCatalog({
    stateDir: dir,
    now: () => new Date(t),
    get: async () => (fail ? { status: 401, body: `{"error":"bad key ${KEY}"}` } : { status: 200, body: JSON.stringify(LIVE) }),
  });
  const a = await cat.list("nous");
  assert.equal(a.source, "builtin");
  assert.ok(a.models.some((m) => m.id === "deepseek/deepseek-v4-flash-0731"));
  assert.match(a.message, /key/i);
  assert.ok(!JSON.stringify(a).includes(KEY), "upstream body is never echoed");
  fail = false;
  assert.equal((await cat.list("nous", { refresh: true })).source, "live");
  fail = true;
  t += 10 * 3_600_000;
  const b = await cat.list("nous");
  assert.equal(b.source, "cache");
  assert.equal(b.models.length, 3);
  assert.match(b.message, /could not refresh/i);
  // a new process reads the cache file
  const cat2 = createModelsCatalog({ stateDir: dir, now: () => new Date(t), get: async () => { throw new Error("offline"); } });
  const c = await cat2.list("nous");
  assert.equal(c.source, "cache");
  assert.equal(c.models.length, 3);
  assert.ok(!fs.readFileSync(path.join(dir, "models_catalog.json"), "utf8").includes(KEY));
});

test("network error and an empty or non-JSON answer fall back too; unknown providers and ones without /models stay built-in", async () => {
  const boom = createModelsCatalog({ get: async () => { throw new TypeError("fetch failed"); } });
  const a = await boom.list("nous");
  assert.equal(a.source, "builtin");
  assert.match(a.message, /reach/i);
  const junk = createModelsCatalog({ get: async () => ({ status: 200, body: "<html>" }) });
  assert.equal((await junk.list("nous")).source, "builtin");
  const empty = createModelsCatalog({ get: async () => ({ status: 200, body: '{"data":[]}' }) });
  assert.equal((await empty.list("nous")).source, "builtin");
  let called = 0;
  const g = createModelsCatalog({ get: async () => (called++, { status: 200, body: "{}" }) });
  const r = await g.list("anthropic");
  assert.equal(r.source, "builtin");
  assert.equal(called, 0);
  await assert.rejects(() => g.list("nope"), /unknown provider/);
});

test("egressModelsGet asks the core socket for /egress/<provider>/v1/models and sends no credential", async () => {
  const dir = tmp();
  const sock = path.join(dir, "core.sock");
  const seen: http.IncomingHttpHeaders[] = [];
  let url = "";
  const srv = http.createServer((req, res) => {
    seen.push(req.headers);
    url = req.url ?? "";
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(LIVE));
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  try {
    const out = await egressModelsGet(sock)("nous");
    assert.equal(out.status, 200);
    assert.equal(url, "/egress/nous/v1/models");
    assert.equal(seen[0]!["authorization"], undefined);
    assert.equal(seen[0]!["x-trellis-purpose"], "model");
    const cat = createModelsCatalog({ get: egressModelsGet(sock) });
    assert.equal((await cat.list("nous")).models.length, 3);
  } finally {
    srv.close();
  }
});

test("D3: models_catalog returns source live with many models from a fake 200 response and never leaks the key", async () => {
  const dir = tmp();
  const sock = path.join(dir, "core.sock");
  const many = Array.from({ length: 410 }, (_, i) => ({ id: `nous/model-${i + 1}`, context_length: 131072 }));
  const srv = http.createServer((req, res) => {
    if (req.url === "/egress/nous/v1/models" && req.headers["x-trellis-purpose"] === "model") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ object: "list", data: many }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((r) => srv.listen(sock, r));
  try {
    const cat = createModelsCatalog({ stateDir: dir, get: egressModelsGet(sock) });
    const res = await cat.list("nous");
    assert.equal(res.source, "live");
    assert.equal(res.models.length, 410);
    assert.equal(res.message, "");
    assert.ok(!JSON.stringify(res).includes(KEY));
  } finally {
    srv.close();
  }
});

test("K54 c4: claude model list returns the builtin pinned preset list with zero egress calls", async () => {
  let called = 0;
  const cat = createModelsCatalog({ get: async () => (called++, { status: 200, body: "{}" }) });
  const res = await cat.list("claude", { refresh: true });
  assert.equal(called, 0);
  assert.equal(res.provider, "claude");
  assert.equal(res.source, "builtin");
  assert.equal(res.fetched_at, null);
  assert.equal(res.message, "");
  assert.ok(res.models.some((m) => m.id === "claude-sonnet-5-5[1m]" && m.context_window === 1_000_000));
  assert.ok(res.models.some((m) => m.id === "claude-haiku-4-5-20251001" && m.context_window === 200_000));
  assert.equal(res.models.some((m) => m.id.includes("mythos")), false, "access-gated models stay out of builtin list");
});
