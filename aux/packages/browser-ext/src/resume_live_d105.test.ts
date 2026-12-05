// D105 (Kheira v1.0.6): when the add-on comes back to a node (a node restart), every attached tab's live picture is started again:
// the screencast is restarted (Chrome then paints a fresh frame at once), the 500 ms gap and a stuck shrink are forgotten, so the
// first picture for the fresh node is not held back.
import assert from "node:assert/strict";
import { test } from "node:test";

import { DebuggerTabDriver } from "./debugger_driver.ts";
import { BrowserSessionClient } from "./session_client.ts";

function chromeRig() {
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
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener(fn: typeof onEvent) { onEvent = fn; } },
    },
    tabs: { async get(id: number) { return { id, title: "T", url: "https://example.com/" }; }, onRemoved: { addListener() {} }, onUpdated: { addListener() {} } },
  };
  const frame = (tabId: number, data: string) => onEvent?.({ tabId }, "Page.screencastFrame", { data, sessionId: 1, metadata: { deviceWidth: 100, deviceHeight: 80 } });
  return { chrome, commands, frame };
}

test("D105: resumeLive restarts the screencast of every attached tab and lets the next frame through at once (no 500 ms gap)", async () => {
  const r = chromeRig();
  const sent: string[] = [];
  let t = 1000;
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, now: () => t, recompress: async (b) => b, onFrame: (f) => sent.push(f.jpeg_b64) });
  await d.attachTab(5);
  await d.attachTab(6);
  r.frame(5, "A");
  await new Promise((x) => setTimeout(x, 5));
  assert.deepEqual(sent, ["A"]);
  r.frame(5, "B"); // 0 ms later: inside the gap, not sent
  await new Promise((x) => setTimeout(x, 5));
  assert.deepEqual(sent, ["A"]);

  const before = r.commands.length;
  await d.resumeLive();
  const after = r.commands.slice(before);
  for (const tab of [5, 6]) {
    const mine = after.filter((c) => c.tabId === tab).map((c) => c.method);
    assert.deepEqual(mine, ["Page.stopScreencast", "Page.startScreencast"], `tab ${tab} screencast restarted`);
  }
  r.frame(5, "C"); // the fresh frame of the restarted screencast, still inside the old gap
  await new Promise((x) => setTimeout(x, 5));
  assert.deepEqual(sent, ["A", "C"]);
  assert.equal(d.getAttachedTabs().length, 2, "the tabs stay attached");
});

test("D105: resumeLive on a tab that cannot restart (closed under us) does not stop the others", async () => {
  const r = chromeRig();
  const d = new DebuggerTabDriver({ chrome: r.chrome as never, recompress: async (b) => b });
  await d.attachTab(5);
  await d.attachTab(6);
  await r.chrome.debugger.detach({ tabId: 5 }); // gone behind the add-on's back
  const before = r.commands.length;
  await d.resumeLive();
  assert.ok(r.commands.slice(before).some((c) => c.tabId === 6 && c.method === "Page.startScreencast"));
});

class FakeWebSocket {
  readyState = 0;
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: string[] = [];
  send(d: string): void { this.sent.push(d); }
  close(): void { this.readyState = 3; }
  open(): void { this.readyState = 1; this.onopen?.({}); }
  drop(): void { this.readyState = 3; this.onclose?.({ code: 1006 }); }
}

test("D105: the session client says it is connected after hello and the tab list, every time it (re)connects", () => {
  const sockets: FakeWebSocket[] = [];
  const timers: Array<() => void> = [];
  const order: string[] = [];
  const c = new BrowserSessionClient({
    nodeOrigin: "https://ryzen:4443", sessionToken: "tok", extVersion: "1",
    createWebSocket: () => { const w = new FakeWebSocket(); sockets.push(w); return w as unknown as WebSocket; },
    setTimer: (fn: () => void) => { timers.push(fn); return timers.length as never; }, clearTimer: () => {},
    getAttachedTabs: () => [{ tab_id: 5, title: "T", url: "https://example.com/" }],
    onSnapshot: async () => ({}), onAct: async () => ({}),
    onConnected: () => order.push(`connected after ${sockets[sockets.length - 1]!.sent.length} messages`),
  } as never);
  c.connect();
  sockets[0]!.open();
  sockets[0]!.drop(); // the node restarted
  timers.shift()!();
  sockets[1]!.open();
  assert.deepEqual(order, ["connected after 2 messages", "connected after 2 messages"], "hello + one tab_attached went first, on both connects");
});
