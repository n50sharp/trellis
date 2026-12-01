// R82-C4 (v0.11.1): the minion pages answer repeat loads with 304 and send text files gzipped.
// docs/research/v0111-performance-review.md finding 8: a minion page load was 37 requests and 965 KB every time.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { startMinionPages, type MinionPagesHandle } from "./minion_pages.ts";

const dirs: string[] = [];
const open: MinionPagesHandle[] = [];
after(async () => {
  await Promise.all(open.map((h) => h.close()));
  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

interface Raw {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
}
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

async function upJoined(): Promise<number> {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r82c4-"));
  dirs.push(stateDir);
  const h = await startMinionPages({ stateDir, port: 0, join: async () => ({ state: "joined" as const }), login: () => "sam" });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Sam", provider: "nous", model: "hermes-4-70b" }) });
  await fetch(`${base}/mission/api/flow/finish`, { method: "POST" });
  return h.port;
}

// The files the minion Operation page pulls in: itself plus every local script, stylesheet and image it names, and
// the same one level down for module imports and css url()s.
async function pageFiles(port: number, headers: Record<string, string>): Promise<string[]> {
  const seen = new Set<string>();
  const queue = ["/mission/static/operate.html"];
  while (queue.length) {
    const p = queue.shift()!;
    if (seen.has(p)) continue;
    seen.add(p);
    const r = await raw(port, p, headers);
    // a name found inside a script or stylesheet may be only a comment or a string: skip what the server does not have
    if (r.status !== 200 && p !== "/mission/static/operate.html") {
      seen.delete(p);
      continue;
    }
    assert.equal(r.status, 200, `GET ${p}`);
    let text = r.body;
    if (r.headers["content-encoding"] === "gzip") text = (await import("node:zlib")).gunzipSync(r.body);
    if (!/\.(html|mjs|css)$/.test(p)) continue;
    for (const m of text.toString("utf8").matchAll(/(?:src|href)="([^"#?]+)"|from "(\.[^"]+)"|import "(\.[^"]+)"|url\(["']?([^"')]+)["']?\)/g)) {
      const ref = m[1] ?? m[2] ?? m[3] ?? m[4]!;
      if (/^(https?:|data:|\/\/)/.test(ref)) continue;
      const abs = ref.startsWith("/") ? ref : path.posix.join(path.posix.dirname(p), ref);
      if (abs.startsWith("/mission/") && !seen.has(abs)) queue.push(abs);
    }
  }
  return [...seen];
}

test("a second load of the minion page transfers under 60 KB", async () => {
  const port = await upJoined();
  const gzip = { "Accept-Encoding": "gzip" };
  const files = await pageFiles(port, gzip);
  assert.ok(files.length >= 5, `expected the page to name several files, got ${files.length}`);

  // operate.html, terminal.* and context-meter.mjs come from minionui/ui.ts (not part of this card): they carry no
  // ETag, so a repeat load pays for them in full. Everything else must 304.
  const etags = new Map<string, string>();
  let first = 0;
  for (const f of files) {
    const r = await raw(port, f, gzip);
    assert.equal(r.status, 200, f);
    if (r.headers.etag) {
      assert.equal(r.headers["cache-control"], "no-cache", f);
      etags.set(f, String(r.headers.etag));
    }
    first += r.body.length;
  }
  assert.ok(etags.size >= files.length - 6, `${etags.size} of ${files.length} files have an ETag`);
  let second = 0;
  for (const f of files) {
    const tag = etags.get(f);
    const r = await raw(port, f, tag ? { ...gzip, "If-None-Match": tag } : gzip);
    assert.equal(r.status, tag ? 304 : 200, f);
    second += r.body.length;
  }
  assert.ok(second < 60 * 1024, `second load ${second} bytes`);
  // and the first load is smaller than the plain one
  let plain = 0;
  for (const f of files) plain += (await raw(port, f)).body.length;
  assert.ok(first < plain, `gzip first load ${first} < plain ${plain}`);
});

test("a minion page HEAD, a missing file and a traversal still answer as before", async () => {
  const port = await upJoined();
  const get = await raw(port, "/mission/static/operate.mjs", { "Accept-Encoding": "gzip" });
  const head = await raw(port, "/mission/static/operate.mjs", { "Accept-Encoding": "gzip" }, "HEAD");
  assert.equal(head.status, 200);
  assert.equal(head.body.length, 0);
  assert.equal(head.headers["content-length"], get.headers["content-length"]);
  assert.equal(head.headers.etag, get.headers.etag);
  assert.equal((await raw(port, "/mission/static/theme/nope.css")).status, 404);
  assert.equal((await raw(port, "/mission/static/theme/..%2f..%2fpackage.json")).status, 404);
  assert.equal((await raw(port, "/mission/static/nothing.mjs")).status, 404);
});
