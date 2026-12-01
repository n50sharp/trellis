// R82-C4 (v0.11.1): tests for the shared page-file sender (ETag, 304, gzip). docs/research/v0111-performance-review.md finding 8.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import zlib from "node:zlib";

import { sendStaticFile } from "./static_send.ts";

const dirs: string[] = [];
const servers: http.Server[] = [];
after(async () => {
  await Promise.all(servers.map((s) => new Promise((r) => s.close(() => r(null)))));
  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "staticsend-"));
  dirs.push(d);
  return d;
}

async function serve(root: string): Promise<number> {
  const server = http.createServer((req, res) => {
    const rel = (req.url ?? "/").slice(1);
    const types: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".png": "image/png", ".css": "text/css; charset=utf-8" };
    const file = path.join(root, rel);
    if (!sendStaticFile(req, res, file, types[path.extname(file)] ?? "application/octet-stream")) {
      res.writeHead(404);
      res.end("nf");
    }
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  return (server.address() as { port: number }).port;
}

interface Raw {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}
// Raw request: node's fetch hides Content-Encoding and the wire size.
function raw(port: number, p: string, headers: Record<string, string> = {}, method = "GET"): Promise<Raw> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    req.end();
  });
}

const BIG = "export const x = 'hello hello hello hello';\n".repeat(200);

test("a first load sends an ETag and Cache-Control: no-cache", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "a.js"), BIG);
  const port = await serve(root);
  const r = await raw(port, "/a.js");
  assert.equal(r.status, 200);
  assert.match(String(r.headers.etag), /^"[^"]+"$/);
  assert.equal(r.headers["cache-control"], "no-cache");
  assert.equal(r.headers["x-content-type-options"], "nosniff");
  assert.equal(r.body.toString("utf8"), BIG);
});

test("a matching If-None-Match gets 304 with no body", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "a.js"), BIG);
  const port = await serve(root);
  const first = await raw(port, "/a.js");
  const etag = String(first.headers.etag);
  const again = await raw(port, "/a.js", { "If-None-Match": etag });
  assert.equal(again.status, 304);
  assert.equal(again.body.length, 0);
  assert.equal(again.headers.etag, etag);
  assert.equal(again.headers["cache-control"], "no-cache");
  // a list, a weak form and * all match; a different tag does not
  assert.equal((await raw(port, "/a.js", { "If-None-Match": `"zzz", ${etag}` })).status, 304);
  assert.equal((await raw(port, "/a.js", { "If-None-Match": `W/${etag}` })).status, 304);
  assert.equal((await raw(port, "/a.js", { "If-None-Match": "*" })).status, 304);
  assert.equal((await raw(port, "/a.js", { "If-None-Match": '"other"' })).status, 200);
});

test("a changed file gives a new ETag and the new bytes", async () => {
  const root = tmp();
  const file = path.join(root, "a.js");
  fs.writeFileSync(file, "one\n");
  const port = await serve(root);
  const first = await raw(port, "/a.js");
  // same size, new content, later mtime
  fs.writeFileSync(file, "two\n");
  const later = new Date(Date.now() + 5000);
  fs.utimesSync(file, later, later);
  const second = await raw(port, "/a.js", { "If-None-Match": String(first.headers.etag) });
  assert.equal(second.status, 200);
  assert.notEqual(second.headers.etag, first.headers.etag);
  assert.equal(second.body.toString("utf8"), "two\n");
  // and a longer file too
  fs.writeFileSync(file, "three three\n");
  const third = await raw(port, "/a.js");
  assert.notEqual(third.headers.etag, second.headers.etag);
  assert.equal(third.body.toString("utf8"), "three three\n");
});

test("gzip only when Accept-Encoding allows it, and only for text types", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "a.js"), BIG);
  fs.writeFileSync(path.join(root, "pic.png"), Buffer.alloc(4000, 7));
  const port = await serve(root);

  const plain = await raw(port, "/a.js");
  assert.equal(plain.headers["content-encoding"], undefined);
  assert.equal(plain.body.length, Buffer.byteLength(BIG));
  assert.match(String(plain.headers.vary), /Accept-Encoding/i);

  const gz = await raw(port, "/a.js", { "Accept-Encoding": "br, gzip;q=0.8" });
  assert.equal(gz.headers["content-encoding"], "gzip");
  assert.ok(gz.body.length < plain.body.length / 4, `gzip ${gz.body.length} vs ${plain.body.length}`);
  assert.equal(String(gz.headers["content-length"]), String(gz.body.length));
  assert.equal(zlib.gunzipSync(gz.body).toString("utf8"), BIG);
  // the gzip form has its own tag, and it 304s on its own tag
  assert.notEqual(gz.headers.etag, plain.headers.etag);
  assert.equal((await raw(port, "/a.js", { "Accept-Encoding": "gzip", "If-None-Match": String(gz.headers.etag) })).status, 304);

  assert.equal((await raw(port, "/a.js", { "Accept-Encoding": "gzip;q=0" })).headers["content-encoding"], undefined);
  assert.equal((await raw(port, "/a.js", { "Accept-Encoding": "identity" })).headers["content-encoding"], undefined);

  const png = await raw(port, "/pic.png", { "Accept-Encoding": "gzip" });
  assert.equal(png.headers["content-encoding"], undefined);
  assert.equal(png.body.length, 4000);
});

test("HEAD sends the same headers as GET and no body", async () => {
  const root = tmp();
  fs.writeFileSync(path.join(root, "a.js"), BIG);
  const port = await serve(root);
  for (const enc of [undefined, "gzip"]) {
    const h: Record<string, string> = enc ? { "Accept-Encoding": enc } : {};
    const g = await raw(port, "/a.js", h);
    const head = await raw(port, "/a.js", h, "HEAD");
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0);
    for (const k of ["content-type", "content-length", "etag", "cache-control", "content-encoding", "vary"]) {
      assert.equal(head.headers[k], g.headers[k], k);
    }
  }
});

test("a missing file or a directory returns false so the caller can answer 404", async () => {
  const root = tmp();
  fs.mkdirSync(path.join(root, "d"));
  const port = await serve(root);
  assert.equal((await raw(port, "/nope.js")).status, 404);
  assert.equal((await raw(port, "/d")).status, 404);
});
