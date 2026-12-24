// D108c (Kheira v1.0.7): run-explore.mjs can connect to an already running browser by its debugging address instead of launching one.
// Real sockets: a tiny fake browser (HTTP /json/version + a WebSocket that answers CDP calls), no Chrome needed.
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs, resolveBrowserWs, wsCdpStream, untilAnswers } from "../explore-lib.mjs";

const here = dirname(fileURLToPath(import.meta.url));

/** a fake browser: /json/version names a WebSocket; each text frame is a CDP call, answered with {id, result:{echo:method}} */
function fakeBrowser({ wsHost } = {}) {
  const calls = [];
  const sockets = new Set();
  const server = createServer((req, res) => {
    if (req.url === "/json/version") {
      const port = server.address().port;
      res.setHeader("content-type", "application/json");
      // like Chrome on Windows: it names itself 127.0.0.1 or localhost, which WSL cannot always reach
      res.end(JSON.stringify({ Browser: "Chrome/fake", webSocketDebuggerUrl: `ws://${wsHost ?? "localhost"}:${port}/devtools/browser/abc` }));
    } else {
      res.statusCode = 404;
      res.end();
    }
  });
  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    const accept = createHash("sha1").update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    let buf = Buffer.alloc(0);
    socket.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        // client frames are masked; small text frames only (< 126 bytes) or 16-bit length
        if (buf.length < 6) return;
        let len = buf[1] & 0x7f;
        let off = 2;
        if (len === 126) {
          if (buf.length < 4) return;
          len = buf.readUInt16BE(2);
          off = 4;
        }
        if (buf.length < off + 4 + len) return;
        const mask = buf.subarray(off, off + 4);
        const payload = Buffer.from(buf.subarray(off + 4, off + 4 + len));
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        buf = buf.subarray(off + 4 + len);
        const msg = JSON.parse(payload.toString("utf8"));
        calls.push(msg);
        const out = Buffer.from(JSON.stringify({ id: msg.id, result: { echo: msg.method, sessionId: msg.sessionId ?? null } }));
        const head = out.length < 126 ? Buffer.from([0x81, out.length]) : Buffer.from([0x81, 126, out.length >> 8, out.length & 255]);
        socket.write(Buffer.concat([head, out]));
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve({
        calls,
        port: server.address().port,
        close: () => new Promise((r) => { for (const s of sockets) s.destroy(); server.close(() => r()); }),
      }),
    ),
  );
}

test("parseArgs takes --connect and then needs no Chrome", () => {
  const o = parseArgs(["--url", "http://x/", "--out", "/o", "--connect", "http://127.0.0.1:9333"]);
  assert.equal(o.connect, "http://127.0.0.1:9333");
  assert.equal(parseArgs(["--url", "http://x/", "--out", "/o"]).connect, undefined);
  assert.throws(() => parseArgs(["--url", "u", "--out", "o", "--connect"]), /unknown or incomplete/);
  assert.throws(() => parseArgs(["--url", "u", "--out", "o", "--connect", "not an address"]), /--connect/);
  assert.throws(() => parseArgs(["--url", "u", "--out", "o", "--connect", "ftp://h:1"]), /--connect/);
});

test("resolveBrowserWs asks the running browser and keeps the address we reached it at", async () => {
  const b = await fakeBrowser({ wsHost: "localhost" });
  try {
    const ws = await resolveBrowserWs(`http://127.0.0.1:${b.port}`);
    // the browser said localhost, we reached it at 127.0.0.1: the address we used wins (WSL reaches Windows on another address)
    assert.equal(ws, `ws://127.0.0.1:${b.port}/devtools/browser/abc`);
  } finally {
    await b.close();
  }
});

test("resolveBrowserWs says plainly when nothing answers", async () => {
  await assert.rejects(resolveBrowserWs("http://127.0.0.1:1", { timeoutMs: 1500 }), /no browser answers at http:\/\/127\.0\.0\.1:1/);
});

test("wsCdpStream carries the product's CdpClient over a real WebSocket", async () => {
  const b = await fakeBrowser();
  const { CdpClient } = await import(pathToFileURL(join(here, "../../../auxiliary/packages/pane/src/driver/cdp.ts")).href);
  const stream = await wsCdpStream(await resolveBrowserWs(`http://127.0.0.1:${b.port}`));
  const client = new CdpClient({ readable: stream, writable: stream }, { defaultTimeoutMs: 3000 });
  try {
    const r = await client.send("Target.createTarget", { url: "about:blank" });
    assert.equal(r.echo, "Target.createTarget");
    const s = client.session("S1");
    const r2 = await s.send("Page.enable");
    assert.equal(r2.sessionId, "S1");
    assert.deepEqual(b.calls.map((c) => c.method), ["Target.createTarget", "Page.enable"]);
    assert.deepEqual(b.calls[0].params, { url: "about:blank" });
  } finally {
    client.close();
    stream.destroy();
    await b.close();
  }
});

test("untilAnswers tries again while the page is busy, then gives the real error", async () => {
  let n = 0;
  const v = await untilAnswers(async () => { if (++n < 3) throw new Error("timed out"); return "ok"; }, { tries: 5, waitMs: 1 });
  assert.equal(v, "ok");
  assert.equal(n, 3);
  let m = 0;
  await assert.rejects(untilAnswers(async () => { m++; throw new Error("still busy"); }, { tries: 3, waitMs: 1 }), /still busy/);
  assert.equal(m, 3);
});

test("run-explore.mjs with --connect does not look for or launch a Chrome", () => {
  // nothing listens on port 1: the run must fail on THAT (no browser answers), never on 'no Chrome found'
  const r = spawnSync(process.execPath, [join(here, "../run-explore.mjs"), "--url", "http://127.0.0.1:1/", "--out", "/tmp/explore-connect-test", "--minutes", "1", "--connect", "http://127.0.0.1:1", "--chrome", "/definitely/not/here"], { encoding: "utf8", timeout: 60_000 });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /EXPLORE_SCORE failed: no browser answers at http:\/\/127\.0\.0\.1:1/);
  assert.doesNotMatch(r.stdout, /no Chrome found/);
});

test("remote-run.sh starts a separate Windows Chrome with its own profile and connects, never touching Kheira's install", async () => {
  const { readFileSync } = await import("node:fs");
  const t = readFileSync(join(here, "../remote-run.sh"), "utf8");
  assert.match(t, /--user-data-dir="\$WINPROFILE"/);
  assert.match(t, /--remote-debugging-port=\$DPORT/);
  assert.match(t, /--connect "\$CONNECT"/);
  assert.match(t, /stop_win_chrome/);
  assert.doesNotMatch(t, /ProgramData|Trellis\\|sc\.exe|Restart-Service|effibit/i);
});
