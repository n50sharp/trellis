// D98 (Kheira v1.0.4): the add-on link to Kheira stopped dropping every few minutes ("frame: read EPIPE", then "is back").
// Cause (found from the code and the effibit01 log; that machine is a Windows named pipe and was not reachable): every frame is its own short
// connection to the core, and ONE failed frame (a connection the core closed, a picture over the core's 512 KiB cap that the service lets through up to 1.5 MB, a 4xx answer) took the
// whole link "down" for the 2 s probe window, so the page stream was cut and the log said down / back every few minutes. Fixed in
// browser_ext.ts: one lost picture is not a drop (3 in a row are), a picture over the core's cap or one the core answered with a 4xx never
// counts. (The add-on service already lets one picture of a tab through per 500 ms, so the connection rate is not the cause.)
// Real add-on WebSocket and HTTP server on loopback; the core is a fake publisher.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createBrowserExt } from "./browser_ext.ts";

const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

interface Core {
  calls: Array<{ kind: string; w?: number; bytes: number }>;
  /** return an error to fail this publish (call number n, 1-based), nothing to accept it */
  fail: (n: number, kind: string, bytes: number) => Error | undefined;
}

async function rig(core: Partial<Core>, opts: { linkProbeMs?: number } = {}) {
  const lines: string[] = [];
  const calls: Core["calls"] = [];
  const tapped: number[] = [];
  let n = 0;
  const tap = (h: { kind: string; w?: number }): void => { if (h.kind === "live.frame") tapped.push(h.w ?? 0); };
  const publisher = {
    tap,
    publish: async (h: { kind: string; w?: number }, body: Uint8Array) => {
      tap(h); // the real SerialPublisher shows every message to its tap (the page's canvas) right before it goes to the core
      calls.push({ kind: h.kind, ...(h.w !== undefined ? { w: h.w } : {}), bytes: body.length });
      const e = core.fail?.(++n, h.kind, body.length);
      if (e) throw e;
      return { dropped: false };
    },
  };
  let skew = 0; // the service's clock: it lets one picture of a tab through per 500 ms, so the test moves its clock, not the wall clock
  const ext = createBrowserExt({
    now: () => Date.now() + skew,
    nodeId: () => "n-1",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: publisher as never,
    onError: (e: unknown) => lines.push(e instanceof Error ? e.message : String(e)),
    ...opts,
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
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Edge", caps: [] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
  // one picture, then wait until it has been shown to the page (every picture ends at the tap, from the core's publish or locally)
  const frame = async (w: number, b64 = JPEG_B64): Promise<void> => {
    skew += 600;
    const before = tapped.length;
    ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: b64, w, h: 80 }));
    await until(() => tapped.length > before, 2000);
  };
  const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (cond()) return true; await new Promise((x) => setTimeout(x, 10)); }
    return cond();
  };
  return {
    lines, calls, tapped, frame, until,
    downLines: () => lines.filter((l) => l.includes("is down")),
    backLines: () => lines.filter((l) => l.includes("is back")),
    async close() { ws.close(); ext.service.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); },
  };
}

const epipe = (): Error => Object.assign(new Error("read EPIPE"), { code: "EPIPE" });

test("D98: a steady tab streams a long run (30 simulated minutes of pictures) while the core drops single pictures: no link drop, every picture reaches the page", async () => {
  // 3000 pictures = 30 minutes at one picture per 600 ms; the core closes every 7th connection (a single lost picture, like effibit01's)
  const r = await rig({ fail: (n, kind) => (kind === "live.frame" && n % 7 === 0 ? epipe() : undefined) });
  try {
    const N = 3000;
    for (let i = 1; i <= N; i++) {
      await r.frame(i);
    }
    assert.ok(await r.until(() => r.calls.length >= N / 2, 15000), `core got ${r.calls.length}`);
    await new Promise((x) => setTimeout(x, 100));
    assert.deepEqual(r.downLines(), [], "no 'link is down' line");
    assert.deepEqual(r.backLines(), [], "no 'link is back' line");
    assert.ok(r.tapped.includes(N), "the page got the newest picture");
  } finally { await r.close(); }
});

test("D98: a picture over the core's 512 KiB cap never goes to the core (the core would answer early and close mid-body = EPIPE) and is no link drop; the page still gets it", async () => {
  const CAP = 512 * 1024;
  const big = Buffer.alloc(CAP + 4096, 7).toString("base64");
  const r = await rig({ fail: (_n, _k, bytes) => (bytes > CAP ? epipe() : undefined) });
  try {
    await r.frame(1); await r.frame(2, big); await r.frame(3);
    assert.ok(await r.until(() => r.tapped.includes(2) && r.tapped.includes(3), 3000), `page got ${r.tapped}`);
    await new Promise((x) => setTimeout(x, 150));
    assert.ok(r.calls.every((c) => c.bytes <= CAP), "nothing over the cap was sent to the core");
    assert.deepEqual(r.downLines(), []);
  } finally { await r.close(); }
});

test("D98: a core that ANSWERS with a 4xx is an answer, not a dead link", async () => {
  const r = await rig({ fail: () => Object.assign(new Error("live.publish failed (400): body read failed"), { code: "E_UNAVAILABLE" }) });
  try {
    for (let i = 1; i <= 12; i++) { await r.frame(i); }
    assert.ok(await r.until(() => r.calls.length >= 6, 3000));
    assert.deepEqual(r.downLines(), []);
  } finally { await r.close(); }
});

test("D98: a REAL drop (every publish fails) still says 'down' once, the page keeps its pictures, and 'back' once when the core answers again", async () => {
  let dead = true;
  const r = await rig({ fail: () => (dead ? epipe() : undefined) }, { linkProbeMs: 40 });
  try {
    for (let i = 1; i <= 30; i++) { await r.frame(i); }
    assert.ok(await r.until(() => r.downLines().length === 1, 3000), `lines: ${r.lines.join(" | ")}`);
    assert.match(r.downLines()[0]!, /the link to Trellis on this machine is down/);
    assert.ok(r.tapped.includes(30), "the page still gets the pictures while the link is down");
    dead = false;
    for (let i = 31; i <= 60; i++) { await r.frame(i); }
    assert.ok(await r.until(() => r.backLines().length === 1, 3000), `lines: ${r.lines.join(" | ")}`);
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(r.downLines().length, 1);
    assert.equal(r.backLines().length, 1);
  } finally { await r.close(); }
});
