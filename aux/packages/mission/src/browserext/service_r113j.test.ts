import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createBrowserExtHttp } from "./http.ts";
import { BrowserExtService } from "./service.ts";

async function rig(requestTimeoutMs = 250) {
  const svc = new BrowserExtService({
    nodeId: "ryzen",
    requestTimeoutMs,
  });
  const h = createBrowserExtHttp(svc);
  const server = http.createServer((req, res) => {
    void h.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!h.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body?: unknown) => {
    const r = await fetch(`http://${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    return { status: r.status, json: (await r.json()) as any };
  };
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.json.ticket });
  assert.equal(paired.status, 200);
  const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${paired.json.session_token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140" }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 1, title: "Inbox", url: "https://mail.example.com/inbox" } }));
  for (let i = 0; i < 100 && svc.list().length === 0; i++) {
    await new Promise((x) => setTimeout(x, 10));
  }
  assert.equal(svc.list().length, 1, "tab 1 attached");
  const paneId = svc.list()[0]!.pane_id;
  return {
    svc,
    ws,
    paneId,
    async close() {
      ws.close();
      svc.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test("R113j A: bare ack with no URL change fails navigate", async () => {
  const r = await rig(250);
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") {
        r.ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "done" }));
      }
    };
    const out = await r.svc.act(r.paneId, "overlord", { kind: "navigate", url: "https://news.example/home" });
    assert.equal(out.ok, false);
    assert.equal(out.result, "failed");
    assert.match(out.error?.message ?? "", /did not open/i);
  } finally {
    await r.close();
  }
});

test("R113j B: echoed url in act_result with no tab_attached fails navigate", async () => {
  const r = await rig(250);
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") {
        r.ws.send(
          JSON.stringify({
            type: "act_result",
            req_id: m.req_id,
            ok: true,
            result: { ok: true, kind: "navigate", url: "https://news.example/home" },
          }),
        );
      }
    };
    const out = await r.svc.act(r.paneId, "overlord", { kind: "navigate", url: "https://news.example/home" });
    assert.equal(out.ok, false);
    assert.equal(out.result, "failed");
    assert.match(out.error?.message ?? "", /did not open/i);
  } finally {
    await r.close();
  }
});

test("R113j C: tab_attached updates URL within time limit so navigate succeeds", async () => {
  const r = await rig(250);
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") {
        r.ws.send(
          JSON.stringify({
            type: "act_result",
            req_id: m.req_id,
            ok: true,
            result: { ok: true, kind: "navigate", url: "https://news.example/home" },
          }),
        );
        setTimeout(() => {
          r.ws.send(
            JSON.stringify({
              type: "tab_attached",
              tab: { tab_id: 1, title: "News", url: "https://news.example/home" },
            }),
          );
        }, 30);
      }
    };
    const out = await r.svc.act(r.paneId, "overlord", { kind: "navigate", url: "https://news.example/home" });
    assert.equal(out.ok, true);
    assert.equal(out.result, "ok");
  } finally {
    await r.close();
  }
});

test("R113j D: same-origin navigate succeeds", async () => {
  const r = await rig(250);
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") {
        r.ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "done" }));
      }
    };
    const out = await r.svc.act(r.paneId, "overlord", { kind: "navigate", url: "https://mail.example.com/sent" });
    assert.equal(out.ok, true);
  } finally {
    await r.close();
  }
});
