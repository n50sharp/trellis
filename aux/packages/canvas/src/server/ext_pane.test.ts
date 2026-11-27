// Card t_67ea0d28: a browser extension tab is a pane in the canvas like any other: its frames and nav item list it with
// its title, pane_closed removes it, and the canvas server hands WebSocket upgrades to the mounted handler.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { PaneOverlayCache } from "./cache.ts";
import { startCanvasServer } from "./index.ts";
import type { CoreBridge, LiveMessage } from "./types.ts";

const msg = (header: Record<string, unknown>, jsonBody?: Record<string, unknown>): LiveMessage => ({
  from: "ryzen",
  header: { pane_id: "x-42-abc123", ...header } as LiveMessage["header"],
  body: new Uint8Array(0),
  ...(jsonBody ? { jsonBody } : {}),
});

test("an extension pane is listed with its title and leaves the list on pane_closed", () => {
  const cache = new PaneOverlayCache();
  cache.ingest(msg({ kind: "live.frame", w: 800, h: 600, css_w: 800, css_h: 600, t_ms: 5, step: 0, lease: { state: "agent", holder: "agent" } }));
  cache.ingest(msg({ kind: "live.overlay", t_ms: 6 }, { item: "nav", title: "Inbox", origin: "https://mail.example.com", t_ms: 6 }));
  const [p] = cache.listPanes();
  assert.equal(p!.pane_id, "x-42-abc123");
  assert.equal(p!.node_id, "ryzen");
  assert.equal(p!.title, "Inbox");
  assert.equal(p!.origin, "https://mail.example.com");
  assert.equal(p!.w, 800);
  cache.ingest(msg({ kind: "live.overlay" }, { item: "pane_closed" }));
  assert.equal(cache.listPanes().length, 0);
});

test("the canvas server passes a WebSocket upgrade to the mounted handler", async () => {
  const core: CoreBridge = {
    fleetStatus: async () => ({ nodes: [] }),
    publishWatch: async () => true,
    subscribeLive: async () => ({ close() {} }),
  };
  const canvas = await startCanvasServer({ core, tcpListen: { port: 0 }, socketPath: "/tmp/trellis-ext-pane-test.sock" });
  try {
    const seen: string[] = [];
    canvas.mountUpgrade((req, socket) => {
      seen.push(String(req.url));
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      return true;
    });
    const port = Number(new URL(canvas.address).port);
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port, path: "/mission/api/browser/session", headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version": "13" } });
      req.on("upgrade", (res) => resolve(res.statusCode ?? 0));
      req.on("response", (res) => resolve(res.statusCode ?? 0));
      req.on("error", reject);
      req.end();
    });
    assert.equal(status, 401);
    assert.deepEqual(seen, ["/mission/api/browser/session"]);
  } finally {
    await canvas.close();
  }
});
