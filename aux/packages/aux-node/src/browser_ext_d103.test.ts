// D103 (Kheira v1.0.4): a big add-on screen picture is shrunk, so the overlord still gets it.
// D98 kept a picture over 480 KiB on the machine's own page only, so on a big or busy screen (a 3D globe) the overlord's picture of the tab
// stopped updating. The add-on now shrinks each picture to fit (debugger_driver.ts); this is the node's last resort for a picture that still
// arrives too big (an older add-on, a failed shrink): it asks the add-on for a small one-off picture and sends THAT to the core.
// Real add-on WebSocket and HTTP server on loopback; the core is a fake publisher.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createBrowserExt } from "./browser_ext.ts";

const CORE_MAX = 480 * 1024;
const SMALL_B64 = Buffer.alloc(20 * 1024, 5).toString("base64");

async function rig(opts: { caps: string[]; shotReply?: (quality: number) => { jpeg_b64: string; w: number; h: number } | "fail" }) {
  const calls: Array<{ kind: string; w?: number; bytes: number }> = [];
  const tapped: Array<{ w: number; bytes: number }> = [];
  const shotsAsked: number[] = [];
  const tap = (h: { kind: string; w?: number }, body: Uint8Array): void => { if (h.kind === "live.frame") tapped.push({ w: h.w ?? 0, bytes: body.length }); };
  const publisher = {
    tap,
    publish: async (h: { kind: string; w?: number }, body: Uint8Array) => {
      tap(h, body);
      if (h.kind === "live.frame") calls.push({ kind: h.kind, ...(h.w !== undefined ? { w: h.w } : {}), bytes: body.length });
      return { dropped: false };
    },
  };
  let skew = 0;
  const ext = createBrowserExt({
    now: () => Date.now() + skew,
    nodeId: () => "n-1",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: publisher as never,
  });
  const server = http.createServer((req, res) => { void ext.http.handle(req, res).then((d) => { if (!d) { res.writeHead(404); res.end(); } }); });
  server.on("upgrade", (req, socket, head) => { if (!ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await (await fetch(base + "/mission/api/browser/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ticket: t.ticket }) })).json() as any;
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws failed")); });
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { type: string; req_id?: string; quality?: number };
    if (m.type !== "shot") return;
    shotsAsked.push(m.quality ?? 0);
    const r = opts.shotReply?.(m.quality ?? 0) ?? "fail";
    ws.send(JSON.stringify(r === "fail"
      ? { type: "shot_result", req_id: m.req_id, ok: false, error: { code: "E_INTERNAL", message: "no picture" } }
      : { type: "shot_result", req_id: m.req_id, ok: true, result: r }));
  };
  ws.send(JSON.stringify({ type: "hello", ext_version: "1.0.4", browser: "Edge", caps: opts.caps }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
  const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (cond()) return true; await new Promise((x) => setTimeout(x, 10)); }
    return cond();
  };
  // one picture; the service's clock moves 600 ms first (it lets one picture of a tab through per 500 ms); waits until the page has it
  const frame = async (w: number, b64: string): Promise<void> => {
    skew += 600;
    ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: b64, w, h: 80 }));
    await until(() => tapped.some((t) => t.w === w), 3000);
  };
  return {
    calls, tapped, shotsAsked, frame, until,
    async close() { ws.close(); ext.service.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); },
  };
}

test("D103: a 1.2 MB add-on picture that still arrives too big is re-asked small and PUBLISHED under 480 KiB: the overlord picture updates", async () => {
  const big = Buffer.alloc(1_200_000, 7).toString("base64");
  const r = await rig({ caps: ["shot"], shotReply: () => ({ jpeg_b64: SMALL_B64, w: 1252, h: 846 }) });
  try {
    await r.frame(100, SMALL_B64);
    r.frame(200, big);
    assert.ok(await r.until(() => r.calls.some((c) => c.w === 1252), 3000), `core got ${JSON.stringify(r.calls)}`);
    assert.ok(r.shotsAsked.length >= 1, "the add-on was asked for a small picture");
    assert.ok(r.calls.every((c) => c.bytes <= CORE_MAX), "nothing over 480 KiB went to the core");
    assert.ok(r.tapped.some((t) => t.w === 1252), "the page shows it too");
    assert.ok(!r.tapped.some((t) => t.bytes > CORE_MAX), "the big original is not shown (the small one replaces it)");
  } finally { await r.close(); }
});

test("D103: small pictures are unchanged: sent as they are, no extra ask of the add-on", async () => {
  const r = await rig({ caps: ["shot"], shotReply: () => ({ jpeg_b64: SMALL_B64, w: 1, h: 1 }) });
  try {
    await r.frame(11, SMALL_B64); await r.frame(12, SMALL_B64);
    assert.ok(await r.until(() => r.calls.length >= 2, 3000));
    assert.deepEqual(r.calls.map((c) => c.w), [11, 12]);
    assert.deepEqual(r.calls.map((c) => c.bytes), [20 * 1024, 20 * 1024]);
    assert.deepEqual(r.shotsAsked, []);
  } finally { await r.close(); }
});

test("D103: if the add-on cannot give a small picture either, the page still gets the big one (and nothing over the cap goes to the core)", async () => {
  const big = Buffer.alloc(1_200_000, 7).toString("base64");
  const r = await rig({ caps: ["shot"], shotReply: () => "fail" });
  try {
    await r.frame(300, big);
    assert.ok(await r.until(() => r.tapped.some((t) => t.w === 300), 3000), "the page got the picture");
    assert.ok(r.calls.every((c) => c.bytes <= CORE_MAX));
  } finally { await r.close(); }
});

test("D103: an older add-on (no shot in its hello) cannot be asked: the big picture stays on the page, as in D98", async () => {
  const big = Buffer.alloc(1_200_000, 7).toString("base64");
  const r = await rig({ caps: [] });
  try {
    await r.frame(400, big);
    assert.ok(await r.until(() => r.tapped.some((t) => t.w === 400), 3000));
    assert.deepEqual(r.calls, []);
    assert.deepEqual(r.shotsAsked, []);
  } finally { await r.close(); }
});
