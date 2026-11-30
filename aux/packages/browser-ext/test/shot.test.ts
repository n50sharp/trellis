// D36: the extension answers a one-off "shot" request at the quality the node asks for, and leaves the live screencast alone.
import test from "node:test";
import assert from "node:assert/strict";
import { BrowserSessionClient, DebuggerTabDriver } from "../src/index.ts";

function rig() {
  const commands: Array<{ method: string; params?: Record<string, unknown> }> = [];
  const attached = new Set<number>();
  const chrome = {
    debugger: {
      async attach(t: { tabId: number }) { attached.add(t.tabId); },
      async detach(t: { tabId: number }) { attached.delete(t.tabId); },
      async sendCommand(t: { tabId: number }, method: string, params?: Record<string, unknown>) {
        if (!attached.has(t.tabId)) throw new Error("Debugger is not attached to the tab");
        commands.push({ method, ...(params ? { params } : {}) });
        if (method === "Page.getLayoutMetrics") return { cssVisualViewport: { clientWidth: 2560, clientHeight: 1440, pageX: 0, pageY: 40 } };
        if (method === "Page.captureScreenshot") return { data: "QUJD" };
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: { async get(id: number) { return { id, title: "T", url: "https://example.com/" }; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  return { chrome, commands };
}

test("driver.shot: one Page.captureScreenshot at the asked quality, capped to the 1280x800 screencast size; the screencast stays q60", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never });
  await d.attachTab(5);
  const out = await d.shot(5, 25);
  assert.deepEqual(out, { jpeg_b64: "QUJD", w: 1280, h: 720 });
  const cap = r.commands.find((c) => c.method === "Page.captureScreenshot")!;
  assert.equal(cap.params?.format, "jpeg");
  assert.equal(cap.params?.quality, 25);
  assert.deepEqual(cap.params?.clip, { x: 0, y: 40, width: 2560, height: 1440, scale: 0.5 });
  assert.equal(r.commands.find((c) => c.method === "Page.startScreencast")?.params?.quality, 60, "the live screencast quality is not lowered");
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
