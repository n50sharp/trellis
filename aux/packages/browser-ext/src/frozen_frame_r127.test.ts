// R127 (Kheira v1.0.9 effibit01, 6 Dec 2026): the overlord's picture of an attached tab froze: every ask returned the same JPEG while
// the tab kept changing. The add-on's picture work had no way back: a screencast that went quiet was restarted only when the add-on
// reconnected, and a re-encode that stalled held every later picture back. Now a picture asked of a quiet tab restarts its screencast
// (at most once per staleFrameMs) and waits for the fresh frame, and a re-encode is given up after recompressTimeoutMs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DebuggerTabDriver } from "./debugger_driver.ts";

function chromeRig(onCommand?: (method: string, tabId: number) => void) {
  const commands: Array<{ tabId: number; method: string }> = [];
  const attached = new Set<number>();
  let onEvent: ((src: { tabId: number }, method: string, params?: Record<string, unknown>) => void) | null = null;
  const chrome = {
    debugger: {
      async attach(t: { tabId: number }) { attached.add(t.tabId); },
      async detach(t: { tabId: number }) { attached.delete(t.tabId); },
      async sendCommand(t: { tabId: number }, method: string) {
        if (!attached.has(t.tabId)) throw new Error("Debugger is not attached to the tab");
        commands.push({ tabId: t.tabId, method });
        onCommand?.(method, t.tabId);
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener(fn: typeof onEvent) { onEvent = fn; } },
    },
    tabs: { async get(id: number) { return { id, title: "God's Eye View", url: "http://127.0.0.1:42003/" }; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  const frame = (tabId: number, data: string) => onEvent?.({ tabId }, "Page.screencastFrame", { data, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } });
  return { chrome, commands, frame };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

test("a picture asked of a tab whose screencast went quiet restarts the screencast and answers with the fresh frame", async () => {
  let t = 1000;
  let rig!: ReturnType<typeof chromeRig>;
  // Chrome paints a fresh frame for a new screencast (here: right after Page.startScreencast)
  rig = chromeRig((method, tabId) => {
    if (method === "Page.startScreencast" && t > 1000) setTimeout(() => rig.frame(tabId, "FRESH"), 1);
  });
  const d = new DebuggerTabDriver({ chrome: rig.chrome as never, now: () => t, recompress: async (b) => b, shotWaitMs: 200 });
  await d.attachTab(7);
  rig.frame(7, "OLD");
  await tick();
  assert.equal((await d.shot(7, 40)).jpeg_b64, "OLD", "a recent frame is answered as it is");
  t += 20_000; // the screencast says nothing for 20 s while the tab keeps changing
  const before = rig.commands.length;
  assert.equal((await d.shot(7, 40)).jpeg_b64, "FRESH");
  const restarts = () => rig.commands.filter((c) => c.method !== "Page.screencastFrameAck");
  assert.deepEqual(rig.commands.slice(before).filter((c) => c.method !== "Page.screencastFrameAck").map((c) => c.method), ["Page.stopScreencast", "Page.startScreencast"]);
  // a page that really does not change is not restarted at every ask: once per staleFrameMs
  const again = restarts().length;
  t += 3_000;
  await d.shot(7, 40);
  assert.equal(restarts().length, again);
});

test("a quiet tab that gives no fresh frame still answers with its newest picture", async () => {
  let t = 1000;
  const rig = chromeRig();
  const d = new DebuggerTabDriver({ chrome: rig.chrome as never, now: () => t, recompress: async (b) => b, shotWaitMs: 30 });
  await d.attachTab(7);
  rig.frame(7, "OLD");
  await tick();
  t += 20_000;
  assert.equal((await d.shot(7, 40)).jpeg_b64, "OLD");
});

test("a re-encode that never ends is given up: the picture is answered and the next live frames are not held back", async () => {
  const t = 1000;
  const rig = chromeRig();
  const sent: string[] = [];
  let stall = true;
  const big = "x".repeat(700_000); // over the live frame cap: the add-on shrinks it
  const d = new DebuggerTabDriver({
    chrome: rig.chrome as never,
    now: () => t,
    recompressTimeoutMs: 30,
    recompress: (b) => (stall ? new Promise<string>(() => {}) : Promise.resolve(b.length > 100 ? "small" : b)),
    onFrame: (f) => sent.push(f.jpeg_b64.length > 100 ? "big" : f.jpeg_b64),
  });
  await d.attachTab(7);
  rig.frame(7, big);
  await new Promise((r) => setTimeout(r, 80)); // the stalled shrink is given up
  stall = false;
  const now2 = { v: 2000 };
  (d as unknown as { now: () => number }).now = () => now2.v; // past the 500 ms gap
  rig.frame(7, big);
  await tick();
  assert.deepEqual(sent, ["big", "small"], "the frame after a stalled shrink is shrunk and sent, not skipped for good");
});
