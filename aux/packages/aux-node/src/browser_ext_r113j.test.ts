import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import { createBrowserExt } from "./browser_ext.ts";

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

async function rig(opts: {
  requestTimeoutMs?: number;
  linkProbeMs?: number;
  failPublish?: () => Error | undefined;
  onError?: (e: unknown) => void;
} = {}) {
  let skew = 0;
  const publisher = {
    tap: () => {},
    publish: async () => {
      const err = opts.failPublish?.();
      if (err) throw err;
      return { dropped: false };
    },
  };
  const ext = createBrowserExt({
    now: () => Date.now() + skew,
    nodeId: () => "ryzen",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: publisher as never,
    desktop: () => null,
    requestTimeoutMs: opts.requestTimeoutMs ?? 250,
    ...(opts.linkProbeMs !== undefined ? { linkProbeMs: opts.linkProbeMs } : {}),
    ...(opts.onError ? { onError: opts.onError } : {}),
  });
  const server = http.createServer((req, res) => {
    void ext.http.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!ext.http.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string, body?: unknown) =>
    (
      await fetch(base + p, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body ?? {}),
      })
    ).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => {
    ws.onopen = () => res();
    ws.onerror = () => rej(new Error("ws failed"));
  });
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140", caps: [] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "Inbox", url: "https://mail.example.com/inbox" } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) {
    await new Promise((x) => setTimeout(x, 10));
  }
  const paneId = ext.service.list()[0]!.pane_id;
  return {
    ext,
    ws,
    paneId,
    advanceClock(ms: number) {
      skew += ms;
    },
    async close() {
      ws.close();
      ext.service.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

test("R113j A: ctl.act navigate fails when fake add-on acks without changing tab URL", async () => {
  const r = await rig({ requestTimeoutMs: 250 });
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
    const ctl = r.ext.panes(null) as {
      act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean; error?: { message: string } }>;
    };
    const res = await ctl.act(r.paneId, "agent", { kind: "navigate", url: "https://news.example/home" });
    assert.equal(res.ok, false);
    assert.match(res.error?.message ?? "", /did not open/i);
  } finally {
    await r.close();
  }
});

test("R113j B: link down/back messages say Kheira and never Trellis", async () => {
  const lines: string[] = [];
  let dead = true;
  const r = await rig({
    linkProbeMs: 40,
    failPublish: () => (dead ? Object.assign(new Error("read EPIPE"), { code: "EPIPE" }) : undefined),
    onError: (e: unknown) => {
      lines.push(e instanceof Error ? e.message : String(e));
    },
  });
  try {
    const until = async (fn: () => boolean, ms = 1500) => {
      for (let i = 0; i < ms / 10 && !fn(); i++) await new Promise((x) => setTimeout(x, 10));
      return fn();
    };
    for (let i = 0; i < 6; i++) {
      r.advanceClock(600);
      r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100 + i, h: 100 }));
      await new Promise((x) => setTimeout(x, 10));
    }
    assert.ok(await until(() => lines.some((l) => /is down/.test(l))), `expected link down message, got: ${lines.join(" | ")}`);
    dead = false;
    await new Promise((x) => setTimeout(x, 60));
    for (let i = 0; i < 6; i++) {
      r.advanceClock(600);
      r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 200 + i, h: 100 }));
      await new Promise((x) => setTimeout(x, 10));
    }
    assert.ok(await until(() => lines.some((l) => /is back/.test(l))), `expected link back message, got: ${lines.join(" | ")}`);

    const downLine = lines.find((l) => /is down/.test(l))!;
    const backLine = lines.find((l) => /is back/.test(l))!;
    assert.match(downLine, /link to Kheira on this machine is down/);
    assert.match(backLine, /link to Kheira on this machine is back/);
    for (const l of lines) {
      assert.doesNotMatch(l, /Trellis/);
    }
  } finally {
    await r.close();
  }
});
