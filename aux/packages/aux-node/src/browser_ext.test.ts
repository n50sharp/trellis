// D36 (v0.10.15): the overlord picture of a browser-extension tab must fit the fleet limit like a CDP pane's does.
// Real frames: JPEGs of a real page rendered in headless Chrome at 1280x800 (browser-ext/test/fixtures, q60 = the live
// screencast quality), a real http server and a real WebSocket as the extension; no network beyond loopback.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createBrowserExt } from "./browser_ext.ts";
import { capturePane, SHOT_MAX_CHARS } from "./fleet_panes.ts";

const fx = (q: number): Buffer => readFileSync(new URL(`../../browser-ext/test/fixtures/page-1280x800-q${q}.jpg`, import.meta.url));
const b64len = (b: Uint8Array): number => Buffer.from(b).toString("base64").length;

async function rig(requestTimeoutMs = 2000) {
  const published: Array<{ kind: string; bytes: number }> = [];
  const publisher = { publish: async (h: { kind: string }, body: Uint8Array) => (published.push({ kind: h.kind, bytes: body.length }), {}) };
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [{ event_id: "e1" }] as never }, publisher: publisher as never, requestTimeoutMs });
  const server = http.createServer((req, res) => {
    void ext.http.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } });
  });
  server.on("upgrade", (req, socket, head) => { if (!ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body?: unknown) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws failed")); });
  return {
    ext, ws, published,
    asked: [] as number[],
    async attach(caps: string[] = ["shot"]) {
      ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140", caps }));
      ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "Web browser - Wikipedia", url: "https://en.wikipedia.org/wiki/Web_browser" } }));
      for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
      return ext.service.list()[0]!.pane_id;
    },
    async close() { ws.close(); ext.service.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); },
  };
}

test("D36: the live screencast frame of a real page is over the fleet limit (why the picture never came)", () => {
  assert.ok(b64len(fx(60)) > SHOT_MAX_CHARS, `q60 real frame is ${b64len(fx(60))} chars`);
  assert.ok(b64len(fx(40)) > SHOT_MAX_CHARS, `q40 real frame is ${b64len(fx(40))} chars`);
  assert.ok(b64len(fx(25)) <= SHOT_MAX_CHARS && b64len(fx(12)) <= SHOT_MAX_CHARS);
});

test("D36: capturePane of an extension tab steps the extension's picture down (40, 25) until it fits; the live frame stays q60", async () => {
  const r = await rig();
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "shot") return;
      r.asked.push(m.quality);
      r.ws.send(JSON.stringify({ type: "shot_result", req_id: m.req_id, ok: true, result: { jpeg_b64: fx(m.quality).toString("base64"), w: 1280, h: 800 } }));
    };
    const paneId = await r.attach();
    // the extension keeps sending its real-size live frame (JPEG q60, > 100k chars)
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(60).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && !r.published.some((p) => p.kind === "live.frame"); i++) await new Promise((x) => setTimeout(x, 10));
    assert.equal(r.published.find((p) => p.kind === "live.frame")?.bytes, fx(60).length, "the minion's own live frame is published untouched at q60");

    const url = await capturePane({ extShot: (id) => r.ext.shot(id) }, paneId);
    assert.match(url, /^data:image\/jpeg;base64,/);
    const data = url.slice("data:image/jpeg;base64,".length);
    assert.ok(data.length <= SHOT_MAX_CHARS, `picture is ${data.length} chars`);
    assert.ok(url.length > 1000, "a real-size picture, not a stub");
    assert.deepEqual(r.asked, [40, 25], "stepped 40 (too big: 110k) then 25 (fits)");
    assert.deepEqual(Buffer.from(data, "base64"), fx(25));
  } finally { await r.close(); }
});

test("D36: a picture is sent even before the first live frame arrived (no more 'waiting forever')", async () => {
  const r = await rig();
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "shot") r.ws.send(JSON.stringify({ type: "shot_result", req_id: m.req_id, ok: true, result: { jpeg_b64: fx(12).toString("base64"), w: 1280, h: 800 } }));
    };
    const paneId = await r.attach();
    const url = await capturePane({ extShot: (id) => r.ext.shot(id) }, paneId);
    assert.ok(url.length - "data:image/jpeg;base64,".length <= SHOT_MAX_CHARS);
  } finally { await r.close(); }
});

test("D36: an older extension (no shot in its hello) is not asked: a fitting live frame, else waiting, as in D34", async () => {
  const r = await rig(150);
  try {
    r.ws.onmessage = (e) => { assert.notEqual(JSON.parse(String(e.data)).type, "shot", "an older extension must not be sent a shot request"); };
    const paneId = await r.attach([]);
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(60).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && !r.published.some((p) => p.kind === "live.frame"); i++) await new Promise((x) => setTimeout(x, 10));
    // only a big frame is known: no picture can be sent, and capturePane never sends an oversize one
    await assert.rejects(capturePane({ extShot: (id) => r.ext.shot(id) }, paneId), /waiting for the first picture/);
    // a small live frame is then good enough
    await new Promise((x) => setTimeout(x, 520)); // past the service's 500 ms gap between frames
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(12).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && r.published.filter((p) => p.kind === "live.frame").length < 2; i++) await new Promise((x) => setTimeout(x, 10));
    const url = await capturePane({ extShot: (id) => r.ext.shot(id) }, paneId);
    assert.deepEqual(Buffer.from(url.slice("data:image/jpeg;base64,".length), "base64"), fx(12));
  } finally { await r.close(); }
});

test("D36: an extension that says it can shot but does not answer in time: error, and an oversize live frame is still never sent", async () => {
  const r = await rig(150);
  try {
    r.ws.onmessage = () => {};
    const paneId = await r.attach();
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(60).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && !r.published.some((p) => p.kind === "live.frame"); i++) await new Promise((x) => setTimeout(x, 10));
    await assert.rejects(capturePane({ extShot: (id) => r.ext.shot(id) }, paneId), /too large/);
  } finally { await r.close(); }
});
