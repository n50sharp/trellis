// D64 + D67 (Kheira v1.0.1) on the add-on side of the session: a dropped connection is retried with backoff using the
// session the add-on already holds (never a new pairing), attach_tab is answered, unpair tells the node to forget it.
import assert from "node:assert/strict";
import { test } from "node:test";

import { BrowserSessionClient } from "./session_client.ts";

class FakeWebSocket {
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  closedWith?: number;
  url: string;
  protocols: string[];
  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
  }
  send(d: string): void { this.sent.push(d); }
  close(code?: number): void { this.readyState = 3; this.closedWith = code; }
  open(): void { this.readyState = 1; this.onopen?.({}); }
  drop(code = 1006): void { this.readyState = 3; this.onclose?.({ code, reason: "" }); }
  say(o: unknown): void { this.onmessage?.({ data: JSON.stringify(o) }); }
  out(): any[] { return this.sent.map((s) => JSON.parse(s)); }
}

function rig(extra: Record<string, unknown> = {}) {
  const sockets: FakeWebSocket[] = [];
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const c = new BrowserSessionClient({
    nodeOrigin: "https://ryzen:4443",
    sessionToken: "saved-token",
    extVersion: "0.11.5",
    createWebSocket: (u, p) => { const w = new FakeWebSocket(u, p as string[]); sockets.push(w); return w as unknown as WebSocket; },
    setTimer: (fn: () => void, ms: number) => { timers.push({ fn, ms }); return timers.length as never; },
    clearTimer: () => {},
    getAttachedTabs: () => [],
    onSnapshot: async () => ({}),
    onAct: async () => ({}),
    ...extra,
  } as never);
  return { c, sockets, timers };
}

test("D64: a dropped connection is retried with backoff using the saved session token every time; the node coming back is accepted", () => {
  const r = rig();
  r.c.connect();
  r.sockets[0]!.open();
  r.sockets[0]!.drop(1006); // the node restarted
  assert.equal(r.timers.length, 1);
  assert.equal(r.timers[0]!.ms, 1000);
  r.timers.shift()!.fn();
  r.sockets[1]!.drop(1006); // still down
  assert.equal(r.timers[0]!.ms, 2000, "backoff grows");
  r.timers.shift()!.fn();
  r.sockets[2]!.open(); // back
  assert.equal(r.c.getStatus(), "connected");
  for (const s of r.sockets) assert.deepEqual(s.protocols, ["trellis-ext.saved-token"], "the same session every time, no new pairing");
  r.timers.length = 0;
  r.sockets[2]!.drop(1006);
  assert.equal(r.timers[0]!.ms, 1000, "the backoff starts over after a good connection");
});

test("D64: the add-on keeps retrying for as long as the node is away (never gives up on a network drop)", () => {
  const r = rig();
  r.c.connect();
  for (let i = 0; i < 30; i++) {
    r.sockets[i]!.drop(1006);
    assert.equal(r.timers.length, 1, `retry scheduled after drop ${i}`);
    assert.ok(r.timers[0]!.ms <= 30_000);
    r.timers.shift()!.fn();
  }
  assert.equal(r.sockets.length, 31);
});

test("D67: hello says attach_tab when the add-on can attach an existing tab by its address", () => {
  const a = rig({ onOpenTab: async () => ({}), onAttachTab: async () => ({}) });
  a.c.connect();
  a.sockets[0]!.open();
  assert.deepEqual(a.sockets[0]!.out()[0].caps, ["open_tab", "attach_tab"]);
  const old = rig({ onOpenTab: async () => ({}) });
  old.c.connect();
  old.sockets[0]!.open();
  assert.deepEqual(old.sockets[0]!.out()[0].caps, ["open_tab"]);
});

test("D67: attach_tab is answered with the attached tab; a failure is answered with its code and message", async () => {
  const seen: string[] = [];
  const r = rig({
    onAttachTab: async (req: { url: string }) => {
      seen.push(req.url);
      if (req.url.includes("gone")) throw Object.assign(new Error("no tab with that address"), { code: "E_NOT_FOUND" });
      return { tab_id: 7, title: "Sign in", url: req.url };
    },
  });
  r.c.connect();
  const ws = r.sockets[0]!;
  ws.open();
  ws.say({ type: "attach_tab", req_id: "a1", url: "https://x.example.com/" });
  ws.say({ type: "attach_tab", req_id: "a2", url: "https://gone.example.com/" });
  await new Promise((x) => setTimeout(x, 20));
  assert.deepEqual(seen, ["https://x.example.com/", "https://gone.example.com/"]);
  const results = ws.out().filter((m) => m.type === "attach_tab_result");
  assert.deepEqual(results[0], { type: "attach_tab_result", req_id: "a1", ok: true, tab: { tab_id: 7, title: "Sign in", url: "https://x.example.com/" } });
  assert.equal(results[1].ok, false);
  assert.equal(results[1].error.code, "E_NOT_FOUND");
});

test("D67: an add-on without attach_tab answers E_BAD_REQUEST", async () => {
  const r = rig();
  r.c.connect();
  r.sockets[0]!.open();
  r.sockets[0]!.say({ type: "attach_tab", req_id: "a1", url: "https://x.example.com/" });
  await new Promise((x) => setTimeout(x, 10));
  const res = r.sockets[0]!.out().find((m) => m.type === "attach_tab_result");
  assert.equal(res.ok, false);
  assert.equal(res.error.code, "E_BAD_REQUEST");
});

test("D64: unpair tells the node to forget the pairing, then closes for good (no reconnect)", () => {
  const r = rig();
  r.c.connect();
  r.sockets[0]!.open();
  r.c.unpair();
  assert.ok(r.sockets[0]!.out().some((m) => m.type === "unpair"));
  assert.equal(r.sockets[0]!.readyState, 3);
  assert.equal(r.c.getStatus(), "disconnected");
  assert.equal(r.timers.length, 0);
  assert.equal(r.sockets.length, 1);
});

test("D64: unpair with no connection just disconnects", () => {
  const r = rig();
  r.c.connect();
  r.c.unpair();
  assert.equal(r.c.getStatus(), "disconnected");
});

test("D72: detach_tab is handed to onDetachTab with its tab id and nothing is answered; a throwing or missing handler is swallowed", async () => {
  const seen: number[] = [];
  const r = rig({ onDetachTab: async (req: { tab_id: number }) => { seen.push(req.tab_id); } });
  r.c.connect();
  r.sockets[0]!.open();
  const before = r.sockets[0]!.out().length;
  r.sockets[0]!.say({ type: "detach_tab", tab_id: 41 });
  await new Promise((x) => setTimeout(x, 10));
  assert.deepEqual(seen, [41]);
  assert.equal(r.sockets[0]!.out().length, before, "no reply");

  const bad = rig({ onDetachTab: async () => { throw new Error("tab already gone"); } });
  bad.c.connect();
  bad.sockets[0]!.open();
  bad.sockets[0]!.say({ type: "detach_tab", tab_id: 5 });
  await new Promise((x) => setTimeout(x, 10));
  assert.equal(bad.c.getStatus(), "connected", "an error does not break the session");

  const none = rig();
  none.c.connect();
  none.sockets[0]!.open();
  const n = none.sockets[0]!.out().length;
  none.sockets[0]!.say({ type: "detach_tab", tab_id: 5 });
  await new Promise((x) => setTimeout(x, 10));
  assert.equal(none.sockets[0]!.out().length, n);
  assert.equal(none.c.getStatus(), "connected");
});
