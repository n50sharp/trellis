// D86 (Kheira v1.0.4): a live.publish whose connection the core drops before it took the request ("read EPIPE") is sent once more on a
// fresh connection. Real unix socket, no network.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import net from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SocketCoreApi } from "./panes.ts";

const header = { kind: "live.overlay", pane_id: "x-1", body_type: "application/json" } as never;

async function core(drop: number) {
  const dir = mkdtempSync(path.join(tmpdir(), "d86-"));
  const sock = path.join(dir, "core.sock");
  let seen = 0;
  let served = 0;
  const server = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => {
      served++;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ dropped: false }));
    });
  });
  // the first `drop` connections are closed the moment they arrive, like a core that dropped the link
  server.on("connection", (c: net.Socket) => {
    seen++;
    if (seen <= drop) c.destroy();
  });
  await new Promise<void>((r) => server.listen(sock, r));
  return {
    sock,
    served: () => served,
    seen: () => seen,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("D86: a publish whose first connection the core drops is sent again once and succeeds", async () => {
  const c = await core(1);
  const api = new SocketCoreApi(c.sock);
  try {
    const r = await api.publish(header, Buffer.from("{}"));
    assert.deepEqual(r, { dropped: false });
    assert.equal(c.served(), 1);
    assert.equal(c.seen(), 2);
  } finally {
    await c.close();
  }
});

test("D86/D98: five dropped connections in a row fail the publish after three tries (not forever)", async () => {
  const c = await core(5);
  const api = new SocketCoreApi(c.sock);
  try {
    await assert.rejects(api.publish(header, Buffer.from("{}")));
    assert.equal(c.seen(), 3);
  } finally {
    await c.close();
  }
});
