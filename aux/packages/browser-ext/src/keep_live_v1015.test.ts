// v1.0.15 canvas (Cheng 7 Dec: "it not showing what the agents is doing on the canvas at all"): the agent drove the owner's
// God's Eye View tab while the owner watched the Kheira Operate page in the same browser. Chrome does not paint a background
// tab (requestAnimationFrame stops, Page.startScreencast sends no frames), so the canvas kept one old picture for the whole run.
// While an agent works on an attached tab the add-on keeps that tab painting with CDP focus emulation (Chrome renders it as if
// it were in front) and lets it go after keepLiveMs without agent work. No tab is switched, focused or moved.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DebuggerTabDriver } from "./debugger_driver.ts";

const FOCUS = "Emulation.setFocusEmulationEnabled";

function rig(opts: { failFocus?: boolean } = {}) {
  const calls: Array<{ tabId: number; method: string; params?: Record<string, unknown> }> = [];
  const attached = new Set<number>();
  const chrome = {
    debugger: {
      async attach(t: { tabId: number }) { attached.add(t.tabId); },
      async detach(t: { tabId: number }) { attached.delete(t.tabId); },
      async sendCommand(t: { tabId: number }, method: string, params?: Record<string, unknown>) {
        if (!attached.has(t.tabId)) throw new Error("Debugger is not attached to the tab");
        calls.push({ tabId: t.tabId, method, ...(params ? { params } : {}) });
        if (opts.failFocus && method === FOCUS) throw new Error("Emulation not allowed");
        if (method === "Accessibility.getFullAXTree") return { nodes: [] };
        if (method === "Runtime.evaluate") return { result: { value: { url: "https://example.com/", title: "T", text: "", viewport: { w: 800, h: 600 }, headings: [] } } };
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: { async get(id: number) { return { id, title: "T", url: "https://example.com/" }; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let next = 1;
  const setTimer = (fn: () => void, ms: number) => { const id = next++; timers.set(id, { fn, ms }); return id; };
  const clearTimer = (id: unknown) => { timers.delete(id as number); };
  const fire = () => { for (const [id, t] of [...timers]) { timers.delete(id); t.fn(); } };
  const focus = (tabId: number) => calls.filter((c) => c.tabId === tabId && c.method === FOCUS).map((c) => c.params?.enabled);
  return { chrome, calls, timers, setTimer, clearTimer, fire, focus };
}

const click = { kind: "click", x: 10, y: 20 } as never;

test("v1.0.15 canvas: an agent act on an attached tab keeps it painting (focus emulation on) before the input goes in", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b, setTimer: r.setTimer, clearTimer: r.clearTimer } as never);
  await d.attachTab(5);
  assert.deepEqual(r.focus(5), [], "attaching alone does not change how the browser paints the tab");
  await d.act(5, click);
  assert.deepEqual(r.focus(5), [true]);
  const order = r.calls.filter((c) => c.tabId === 5).map((c) => c.method);
  assert.ok(order.indexOf(FOCUS) < order.indexOf("Input.dispatchMouseEvent"), "the tab paints before the click, so the canvas shows the click");
  await d.act(5, click);
  await d.act(5, click);
  assert.deepEqual(r.focus(5), [true], "turned on once while the agent keeps working");
});

test("v1.0.15 canvas: a page read (snapshot) also keeps the tab painting", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b, setTimer: r.setTimer, clearTimer: r.clearTimer } as never);
  await d.attachTab(7);
  await d.snapshot(7);
  assert.deepEqual(r.focus(7), [true]);
});

test("v1.0.15 canvas: after keepLiveMs with no agent work the tab is let go; the next act turns it on again", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b, setTimer: r.setTimer, clearTimer: r.clearTimer, keepLiveMs: 60_000 } as never);
  await d.attachTab(5);
  await d.act(5, click);
  assert.equal(r.timers.size, 1, "one let-go timer per tab");
  assert.equal([...r.timers.values()][0]!.ms, 60_000);
  await d.act(5, click);
  assert.equal(r.timers.size, 1, "each act restarts the same timer, never piles them up");
  r.fire();
  await new Promise((x) => setTimeout(x, 5));
  assert.deepEqual(r.focus(5), [true, false], "let go: the browser paints the tab its own way again");
  await d.act(5, click);
  assert.deepEqual(r.focus(5), [true, false, true]);
});

test("v1.0.15 canvas: default window is 2 minutes", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b, setTimer: r.setTimer, clearTimer: r.clearTimer } as never);
  await d.attachTab(5);
  await d.act(5, click);
  assert.equal([...r.timers.values()][0]!.ms, 120_000);
});

test("v1.0.15 canvas: a detached tab drops its timer and gets no late command", async () => {
  const r = rig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b, setTimer: r.setTimer, clearTimer: r.clearTimer } as never);
  await d.attachTab(5);
  await d.act(5, click);
  await d.detachTab(5);
  assert.equal(r.timers.size, 0, "no timer left for a tab that is gone");
  const before = r.calls.length;
  r.fire();
  await new Promise((x) => setTimeout(x, 5));
  assert.equal(r.calls.length, before);
});

test("v1.0.15 canvas: a browser that refuses focus emulation never fails the agent's act", async () => {
  const r = rig({ failFocus: true });
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b, setTimer: r.setTimer, clearTimer: r.clearTimer } as never);
  await d.attachTab(5);
  const out = await d.act(5, click);
  assert.equal(out.ok, true);
  assert.ok(r.calls.some((c) => c.method === "Input.dispatchMouseEvent"));
});
