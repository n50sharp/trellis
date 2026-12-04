// D103 (Kheira v1.0.4): a big screencast frame is shrunk in the add-on until it fits the core's limit (480 KiB), so the overlord
// still gets it. Quality goes down step by step from the live quality (60), then the picture is scaled down keeping its aspect.
// The tab is never asked to draw again (D84): the only CDP calls are the screencast acks.
import test from "node:test";
import assert from "node:assert/strict";
import { DebuggerTabDriver, type ScreencastFrame } from "../src/index.ts";
import { recompressJpeg } from "../src/debugger_driver.ts";

const FRAME_MAX_CHARS = Math.ceil((480 * 1024) / 3) * 4; // 480 KiB of picture, as base64 characters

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
  const frame = (tabId: number, data: string, w = 1252, h = 846) =>
    onEvent?.({ tabId }, "Page.screencastFrame", { data, sessionId: 1, metadata: { deviceWidth: w, deviceHeight: h } });
  return { chrome, commands, frame };
}

const until = async (cond: () => boolean, ms = 2000): Promise<void> => {
  const end = Date.now() + ms;
  while (Date.now() < end && !cond()) await new Promise((x) => setTimeout(x, 5));
};

test("D103 driver: a 1.2 MB frame is shrunk before it is sent; a small frame goes out unchanged and is not re-encoded", async () => {
  const r = rig();
  const sent: ScreencastFrame[] = [];
  const asked: Array<{ chars: number; quality: number; maxChars: number }> = [];
  let t = 1000;
  const d = new DebuggerTabDriver({
    chrome: r.chrome as never,
    now: () => t,
    onFrame: (f) => sent.push(f),
    recompress: async (b64, quality, maxChars) => { asked.push({ chars: b64.length, quality, maxChars }); return "s".repeat(100_000); },
  });
  await d.attachTab(5);
  const big = "B".repeat(1_600_000); // 1.2 MB of picture as base64
  const small = "S".repeat(40_000);
  r.frame(5, small);
  await until(() => sent.length === 1);
  t += 600;
  r.frame(5, big, 1252, 846);
  await until(() => sent.length === 2);
  assert.equal(sent[0]!.jpeg_b64, small, "small frame unchanged");
  assert.equal(sent[1]!.jpeg_b64.length, 100_000, "the big frame went out shrunk");
  assert.ok(sent[1]!.jpeg_b64.length <= FRAME_MAX_CHARS);
  assert.deepEqual(asked, [{ chars: 1_600_000, quality: 60, maxChars: FRAME_MAX_CHARS }], "only the big frame was re-encoded, starting from the live quality 60");
  assert.deepEqual([sent[1]!.w, sent[1]!.h], [1252, 846], "the tab's own size is reported");
  assert.equal(r.commands.filter((c) => c.method === "Page.captureScreenshot").length, 0, "D84: the tab is not asked to draw");
  assert.equal(r.commands.filter((c) => /^Emulation\./.test(c.method)).length, 0, "no resize of the tab either")
});

test("D103 driver: if re-encoding fails, the original frame is still sent (the node re-encodes as a last resort); a frame is never dropped", async () => {
  const r = rig();
  const sent: ScreencastFrame[] = [];
  const d = new DebuggerTabDriver({
    chrome: r.chrome as never,
    onFrame: (f) => sent.push(f),
    recompress: async () => { throw new Error("no canvas"); },
  });
  await d.attachTab(5);
  const big = "B".repeat(1_600_000);
  r.frame(5, big);
  await until(() => sent.length === 1);
  assert.equal(sent[0]!.jpeg_b64, big);
});

// A canvas stand-in: the JPEG size follows width * height * quality, so the real step-down logic can be seen.
function fakeCanvas(bytesPerPixelQuality: number) {
  const made: Array<{ w: number; h: number; q: number }> = [];
  const g = globalThis as Record<string, unknown>;
  const saved = { OffscreenCanvas: g.OffscreenCanvas, createImageBitmap: g.createImageBitmap };
  g.createImageBitmap = async () => ({ width: 1252, height: 846, close() {} });
  g.OffscreenCanvas = class {
    width: number;
    height: number;
    constructor(w: number, h: number) { this.width = w; this.height = h; }
    getContext() { return { drawImage() {} }; }
    async convertToBlob(o: { quality: number }) {
      const q = Math.round(o.quality * 100);
      made.push({ w: this.width, h: this.height, q });
      return new Blob([new Uint8Array(Math.round(this.width * this.height * q * bytesPerPixelQuality))]);
    }
  };
  return { made, restore: () => { g.OffscreenCanvas = saved.OffscreenCanvas; g.createImageBitmap = saved.createImageBitmap; } };
}

const start = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");

test("D103 recompress: lowers quality step by step from 60 first and keeps the full size while that is enough", async () => {
  const c = fakeCanvas(0.0189); // 1252x846 at q60 = ~1.2 MB
  try {
    const out = await recompressJpeg(start, 60, FRAME_MAX_CHARS, { step: 10, floor: 20 });
    assert.ok(out.length <= FRAME_MAX_CHARS);
    assert.deepEqual(c.made.map((m) => m.q), [60, 50, 40, 30, 20].slice(0, c.made.length), "quality goes down in steps");
    assert.ok(c.made.every((m) => m.w === 1252 && m.h === 846), "no scaling while quality alone is enough");
  } finally { c.restore(); }
});

test("D103 recompress: when the lowest quality is still too big the picture is scaled down, keeping its aspect, until it fits", async () => {
  const c = fakeCanvas(0.06); // a busy picture: even q20 at full size is ~1.2 MB
  try {
    const out = await recompressJpeg(start, 60, FRAME_MAX_CHARS, { step: 10, floor: 20 });
    assert.ok(out.length <= FRAME_MAX_CHARS, `got ${out.length} chars`);
    const last = c.made[c.made.length - 1]!;
    assert.ok(last.w < 1252 && last.q === 20, "scaled at the lowest quality");
    assert.ok(Math.abs(last.w / last.h - 1252 / 846) < 0.02, "aspect kept");
    assert.deepEqual(c.made.slice(0, 5).map((m) => m.q), [60, 50, 40, 30, 20]);
  } finally { c.restore(); }
});

test("D103 recompress: the D84 default (no options) is unchanged", async () => {
  const c = fakeCanvas(0.0189);
  try {
    await recompressJpeg(start, 12, 100000);
    assert.equal(c.made[0]!.q, 12);
  } finally { c.restore(); }
});
