// D36: the extension answers a one-off "shot" request at the quality the node asks for, and leaves the live screencast alone.
import test from "node:test";
import assert from "node:assert/strict";
import { BrowserSessionClient, DebuggerTabDriver } from "../src/index.ts";
import { recompressJpeg } from "../src/debugger_driver.ts";

function rig() {
  const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const attached = new Set<number>();
  let onEvent: ((src: { tabId: number }, method: string, params?: Record<string, unknown>) => void) | null = null;
  const chrome = {
    debugger: {
      async attach(t: { tabId: number }) { attached.add(t.tabId); },
      async detach(t: { tabId: number }) { attached.delete(t.tabId); },
      async sendCommand(t: { tabId: number }, method: string, params?: Record<string, unknown>) {
        if (!attached.has(t.tabId)) throw new Error("Debugger is not attached to the tab");
        commands.push({ method, ...(params ? { params } : {}) });
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener(fn: typeof onEvent) { onEvent = fn; } },
    },
    tabs: { async get(id: number) { return { id, title: "T", url: "https://example.com/" }; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  // A screencast frame as Chrome sends it (deviceWidth/Height = the tab's own CSS size).
  const frame = (tabId: number, data: string, w = 1252, h = 846) =>
    onEvent?.({ tabId }, "Page.screencastFrame", { data, sessionId: 1, metadata: { deviceWidth: w, deviceHeight: h } });
  return { chrome, commands, frame };
}

// D84: the overlord's picture must never touch the page (Page.captureScreenshot with clip.scale made the tab redraw at a
// scaled size, so both canvases flipped). shot() recompresses the last screencast frame inside the add-on.
test("driver.shot (D84): no Page.captureScreenshot and no layout call; uses the last screencast frame, recompressed at the asked quality; size stays the tab's size", async () => {
  const r = rig();
  const calls: Array<{ b64: string; quality: number; maxChars: number }> = [];
  const d = new DebuggerTabDriver({
    chrome: r.chrome as never,
    recompress: async (b64, quality, maxChars) => { calls.push({ b64, quality, maxChars }); return `r:${b64}`; },
  });
  await d.attachTab(5);
  r.frame(5, "OLD");
  r.frame(5, "NEWEST"); // inside the 500 ms frame throttle: not sent live, but still the latest picture of the tab
  const before = r.commands.length;
  const out = await d.shot(5, 25);
  assert.deepEqual(out, { jpeg_b64: "r:NEWEST", w: 1252, h: 846 }, "the tab's own size, not scaled to 1280x800");
  assert.deepEqual(calls, [{ b64: "NEWEST", quality: 25, maxChars: 100000 }]);
  assert.equal(r.commands.filter((c) => c.method === "Page.captureScreenshot").length, 0);
  assert.equal(r.commands.slice(before).filter((c) => c.method !== "Page.screencastFrameAck").length, 0, "no CDP call at all on the tab");
  assert.equal(r.commands.find((c) => c.method === "Page.startScreencast")?.params?.quality, 60, "the live screencast quality is not lowered");
  await d.shot(5, 25);
  await d.shot(5, 25);
  assert.equal(r.commands.filter((c) => c.method === "Page.captureScreenshot").length, 0, "still none after repeated pictures");
});

test("driver.shot (D84): no frame yet waits for the next screencast frame; gives up after the wait limit", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b64) => b64, shotWaitMs: 60 });
  await d.attachTab(5);
  const pending = d.shot(5, 12);
  setTimeout(() => r.frame(5, "LATE", 800, 600), 10);
  assert.deepEqual(await pending, { jpeg_b64: "LATE", w: 800, h: 600 });
  await d.attachTab(6);
  await assert.rejects(d.shot(6, 12), /no picture/);
  assert.equal(r.commands.filter((c) => c.method === "Page.captureScreenshot").length, 0);
});

test("driver.shot (D84): a picture still over the size limit is refused, not sent", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async () => "x".repeat(100001) });
  await d.attachTab(5);
  r.frame(5, "F");
  await assert.rejects(d.shot(5, 12), /too big/);
});

test("driver.shot (D84): when the tab detaches the old frame is forgotten", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b, shotWaitMs: 20 });
  await d.attachTab(5);
  r.frame(5, "F");
  await d.detachTab(5);
  await assert.rejects(d.shot(5, 12), /not attached/);
  await d.attachTab(5);
  await assert.rejects(d.shot(5, 12), /no picture/);
});

test("driver.shot: a tab that is not attached answers detached", async () => {
  const d = new DebuggerTabDriver({ chrome: rig().chrome as never });
  await assert.rejects(d.shot(9, 12), /not attached/);
});

class FakeWs {
  readyState = 1;
  sent: any[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onerror = null;
  onclose = null;
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() {}
}

test("session client: a shot request is answered with shot_result; without onShot it answers an error", async () => {
  for (const withShot of [true, false]) {
    const ws = new FakeWs();
    const c = new BrowserSessionClient({
      nodeOrigin: "http://127.0.0.1:1", sessionToken: "t", extVersion: "1", getAttachedTabs: () => [],
      onSnapshot: async () => ({}), onAct: async () => ({}),
      ...(withShot ? { onShot: async (req) => ({ jpeg_b64: `q${req.quality}`, w: 1, h: 2 }) } : {}),
      createWebSocket: () => ws as never,
    });
    c.connect();
    ws.onopen?.();
    const hello = ws.sent.find((m) => m.type === "hello");
    assert.deepEqual(hello.caps, withShot ? ["shot"] : undefined, "hello tells the node whether this extension answers a shot");
    ws.onmessage?.({ data: JSON.stringify({ type: "shot", req_id: "r1", tab_id: 3, quality: 40 }) });
    await new Promise((x) => setTimeout(x, 5));
    const res = ws.sent.find((m) => m.type === "shot_result");
    assert.equal(res.req_id, "r1");
    if (withShot) assert.deepEqual(res, { type: "shot_result", req_id: "r1", ok: true, result: { jpeg_b64: "q40", w: 1, h: 2 } });
    else assert.equal(res.ok, false);
  }
});

test("recompressJpeg (D84): re-encodes with OffscreenCanvas at the asked quality, keeps the size, lowers quality when over the limit", async () => {
  const g = globalThis as Record<string, unknown>;
  const saved = { OffscreenCanvas: g.OffscreenCanvas, createImageBitmap: g.createImageBitmap };
  const seen: Array<{ w: number; h: number; q: number }> = [];
  g.createImageBitmap = async () => ({ width: 1252, height: 846, close() {} });
  g.OffscreenCanvas = class {
    width: number;
    height: number;
    constructor(w: number, h: number) { this.width = w; this.height = h; }
    getContext() { return { drawImage() {} }; }
    async convertToBlob(o: { type: string; quality: number }) {
      seen.push({ w: this.width, h: this.height, q: o.quality });
      return new Blob([new Uint8Array(o.quality > 0.5 ? 90000 : 1000)], { type: o.type }); // big at high quality
    }
  };
  try {
    const small = await recompressJpeg(Buffer.from("abc").toString("base64"), 12, 100000);
    assert.deepEqual(seen, [{ w: 1252, h: 846, q: 0.12 }]);
    assert.ok(small.length <= 100000);
    seen.length = 0;
    const out = await recompressJpeg(Buffer.from("abc").toString("base64"), 90, 100000);
    assert.ok(out.length <= 100000, "ended under the limit");
    assert.ok(seen.length > 1 && seen.every((x) => x.w === 1252 && x.h === 846), "quality dropped first; the size stayed the tab's size");
  } finally {
    g.OffscreenCanvas = saved.OffscreenCanvas;
    g.createImageBitmap = saved.createImageBitmap;
  }
});
