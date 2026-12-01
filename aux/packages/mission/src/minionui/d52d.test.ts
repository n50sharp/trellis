// D52d (v0.11.2, CHANGELOG D52 (d)): the five minion page files that R82-C4 left on no-store with no ETag
// (operate.html, terminal.mjs, terminal.css, minion-terminal.mjs, context-meter.mjs) go out through the shared
// cached sender (web/static_send.ts): ETag + 304, gzip for text, Cache-Control: no-cache. Same names and paths.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { after, test } from "node:test";

import { createMinionUi } from "./index.ts";

const dirs: string[] = [];
after(() => dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const FILLER = "/* padding so the file is worth compressing */\n".repeat(40);
const FILES: Record<string, { url: string; type: string; body: string }> = {
  "operate.html": {
    url: "/mission/static/operate.html",
    type: "text/html",
    body: `<!doctype html><html><body><main><section>Operation</section></main></body></html>\n<!-- ${FILLER} -->`,
  },
  "terminal.mjs": { url: "/mission/static/terminal.mjs", type: "text/javascript", body: `export const t = 1;\n${FILLER}` },
  "terminal.css": { url: "/mission/static/terminal.css", type: "text/css", body: `.terminal-panel { color: red }\n${FILLER}` },
  "context-meter.mjs": { url: "/mission/static/context-meter.mjs", type: "text/javascript", body: `export const m = 1;\n${FILLER}` },
  "minion-terminal.mjs": { url: "/mission/static/minion-terminal.mjs", type: "text/javascript", body: "" },
};

async function start() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "minionui-d52d-"));
  dirs.push(root);
  const stateDir = path.join(root, "state");
  const staticDir = path.join(root, "static");
  fs.mkdirSync(stateDir);
  fs.mkdirSync(staticDir);
  // the Operation page is behind setup: a finished setup record lets it through
  fs.writeFileSync(path.join(stateDir, "welcome.json"), JSON.stringify({ name: "m", provider: "p", model: "x", setup_complete: true }) + "\n");
  fs.writeFileSync(path.join(staticDir, "minion-operate.html"), FILES["operate.html"]!.body);
  for (const n of ["terminal.mjs", "terminal.css", "context-meter.mjs"]) fs.writeFileSync(path.join(staticDir, n), FILES[n]!.body);
  const ui = createMinionUi({ stateDir, staticDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam" } as Parameters<typeof createMinionUi>[0]);
  const server = http.createServer((req, res) => void ui.handle(req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const get = (p: string, headers: Record<string, string> = {}, method = "GET") =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: p, method, headers }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on("error", reject);
      req.end();
    });
  return { get, staticDir, close: () => new Promise<void>((r) => server.close(() => r())) };
}

for (const [name, f] of Object.entries(FILES)) {
  test(`${name}: ETag, 304 on a matching If-None-Match, gzip with Accept-Encoding, no-cache`, async () => {
    const s = await start();
    try {
      const plain = await s.get(f.url);
      assert.equal(plain.status, 200);
      assert.equal(plain.headers["cache-control"], "no-cache");
      assert.ok(String(plain.headers["content-type"]).startsWith(f.type), String(plain.headers["content-type"]));
      assert.equal(plain.headers["content-encoding"], undefined);
      const etag = String(plain.headers["etag"]);
      assert.match(etag, /^"[^"]+"$/);
      assert.ok(plain.body.length > 0);

      const same = await s.get(f.url, { "If-None-Match": etag });
      assert.equal(same.status, 304);
      assert.equal(same.body.length, 0);

      const gz = await s.get(f.url, { "Accept-Encoding": "gzip" });
      assert.equal(gz.status, 200);
      assert.equal(gz.headers["content-encoding"], "gzip");
      assert.equal(gz.headers["vary"], "Accept-Encoding");
      assert.equal(zlib.gunzipSync(gz.body).toString("utf8"), plain.body.toString("utf8"));
      const gzTag = String(gz.headers["etag"]);
      assert.notEqual(gzTag, etag);
      assert.equal((await s.get(f.url, { "Accept-Encoding": "gzip", "If-None-Match": gzTag })).status, 304);

      const head = await s.get(f.url, {}, "HEAD");
      assert.equal(head.status, 200);
      assert.equal(head.body.length, 0);
    } finally {
      await s.close();
    }
  });
}

for (const name of ["operate.html", "terminal.mjs", "terminal.css", "context-meter.mjs"]) {
  test(`${name}: a changed file gets a new ETag and the old one no longer answers 304`, async () => {
    const s = await start();
    try {
      const f = FILES[name]!;
      const file = path.join(s.staticDir, name === "operate.html" ? "minion-operate.html" : name);
      const first = await s.get(f.url);
      const etag1 = String(first.headers["etag"]);
      fs.writeFileSync(file, f.body + "\n/* changed */\n");
      const second = await s.get(f.url, { "If-None-Match": etag1 });
      assert.equal(second.status, 200);
      const etag2 = String(second.headers["etag"]);
      assert.notEqual(etag2, etag1);
      assert.match(second.body.toString("utf8"), /changed/);
      assert.equal((await s.get(f.url, { "If-None-Match": etag2 })).status, 304);
    } finally {
      await s.close();
    }
  });
}

test("the page still carries the Terminal panel and the mount shim, and context-meter answers on both its paths", async () => {
  const s = await start();
  try {
    const html = (await s.get("/mission/static/operate.html")).body.toString("utf8");
    assert.match(html, /id="terminal-slot"/);
    assert.match(html, /minion-terminal\.mjs/);
    const shim = (await s.get("/mission/static/minion-terminal.mjs")).body.toString("utf8");
    assert.match(shim, /mountTerminal/);
    assert.equal((await s.get("/mission/context-meter.mjs")).status, 200);
  } finally {
    await s.close();
  }
});

test("a missing file is still a 404 JSON error", async () => {
  const s = await start();
  try {
    fs.rmSync(path.join(s.staticDir, "terminal.css"));
    const r = await s.get("/mission/static/terminal.css");
    assert.equal(r.status, 404);
    assert.equal(JSON.parse(r.body.toString("utf8")).error.code, "E_NOT_FOUND");
  } finally {
    await s.close();
  }
});
