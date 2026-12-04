// D98 (Kheira v1.0.4): SocketCoreApi.publish tries a dropped connection up to three times (two more, with a short wait), and a body over
// the core's 512 KiB cap is refused here, in plain words, without a connection the core would close mid-body (EPIPE). Real unix socket.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SocketCoreApi } from "./panes.ts";

const header = { kind: "live.frame", pane_id: "x-1", body_type: "image/jpeg" } as never;

async function core(drop: number) {
  const dir = mkdtempSync(path.join(tmpdir(), "d98-"));
  const sock = path.join(dir, "core.sock");
  let seen = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ dropped: false })); });
  });
  server.on("connection", (c: net.Socket) => { seen++; if (seen <= drop) c.destroy(); });
  await new Promise<void>((r) => server.listen(sock, r));
  return {
    sock, seen: () => seen,
    async close() { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); rmSync(dir, { recursive: true, force: true }); },
  };
}

test("D98: two dropped connections in a row cost nothing: the third try gets through", async () => {
  const c = await core(2);
  try {
    assert.deepEqual(await new SocketCoreApi(c.sock).publish(header, Buffer.from("abc")), { dropped: false });
    assert.equal(c.seen(), 3);
  } finally { await c.close(); }
});

test("D98: a body over 512 KiB is refused before any connection, with a plain 'too big' error that is not a link failure", async () => {
  const c = await core(0);
  try {
    await assert.rejects(new SocketCoreApi(c.sock).publish(header, Buffer.alloc(512 * 1024 + 1)), (e: Error) => /live\.publish failed \(400\)/.test(e.message) && /512 KiB/.test(e.message));
    assert.equal(c.seen(), 0);
  } finally { await c.close(); }
});
