// R99a (v0.11.4): the node asks the extension to open a normal tab in the owner's real browser and attach it.
// Fakes only: a fake chrome (tabs.create, tabs.get, debugger) and a fake WebSocket; no live browser.
import assert from "node:assert/strict";
import { test } from "node:test";
import { BrowserSessionClient, DebuggerTabDriver, openRealTab } from "../src/index.ts";

function makeChrome(opts: { loadAfterGets?: number } = {}) {
  const created: Array<{ url: string; active?: boolean }> = [];
  const attachedTabs = new Set<number>();
  const commands: string[] = [];
  const tabs = new Map<number, { id: number; title: string; url: string; status: string; gets: number }>();
  let nextId = 40;
  const chrome = {
    debugger: {
      async attach(t: { tabId: number }) { attachedTabs.add(t.tabId); },
      async detach(t: { tabId: number }) { attachedTabs.delete(t.tabId); },
      async sendCommand(t: { tabId: number }, method: string) {
        commands.push(`${t.tabId}:${method}`);
        return {};
      },
    },
    tabs: {
      async create(p: { url: string; active?: boolean }) {
        created.push(p);
        const id = nextId++;
        tabs.set(id, { id, title: "", url: "about:blank", status: "loading", gets: 0 });
        return { id, url: "about:blank", status: "loading" };
      },
      async get(id: number) {
        const t = tabs.get(id)!;
        t.gets++;
        if (t.gets > (opts.loadAfterGets ?? 2)) Object.assign(t, { status: "complete", title: "Sign in", url: "https://accounts.example.com/signin" });
        return { id: t.id, title: t.title, url: t.url, status: t.status };
      },
    },
  };
  return { chrome, created, attachedTabs, commands };
}

const noSleep = async (): Promise<void> => {};

test("open_tab: a normal active tab is created, waited for, attached, and its info returned", async () => {
  const f = makeChrome();
  const events: Array<{ type: string; tab_id: number }> = [];
  const driver = new DebuggerTabDriver({ chrome: f.chrome, onTabAttached: (t) => events.push({ type: "attached", tab_id: t.tab_id }) });
  const tab = await openRealTab(f.chrome, driver, "https://accounts.example.com/signin", { sleep: noSleep });
  assert.deepEqual(f.created, [{ url: "https://accounts.example.com/signin", active: true }]);
  assert.equal(tab.tab_id, 40);
  assert.equal(tab.url, "https://accounts.example.com/signin", "attached after the page loaded, so the loaded address and title");
  assert.equal(tab.title, "Sign in");
  assert.ok(f.attachedTabs.has(40), "the debugger is attached to the new tab");
  assert.deepEqual(events, [{ type: "attached", tab_id: 40 }], "tab_attached goes out through the same hook as a hand attach");
  assert.ok(driver.isAttached(40));
});

test("open_tab: a page that never finishes loading is still attached after the wait", async () => {
  const f = makeChrome({ loadAfterGets: 10_000 });
  const driver = new DebuggerTabDriver({ chrome: f.chrome });
  const tab = await openRealTab(f.chrome, driver, "https://slow.example.com/", { sleep: noSleep, loadTimeoutMs: 50, pollMs: 1 });
  assert.equal(tab.tab_id, 40);
  assert.ok(f.attachedTabs.has(40));
});

test("open_tab: only http and https; nothing is created for ftp, file, javascript, chrome or a metadata address", async () => {
  const f = makeChrome();
  const driver = new DebuggerTabDriver({ chrome: f.chrome });
  for (const bad of ["ftp://files.example.com/a", "file:///etc/passwd", "javascript:alert(1)", "chrome://settings", "not a url", "http://169.254.169.254/latest"]) {
    await assert.rejects(openRealTab(f.chrome, driver, bad, { sleep: noSleep }), (e: Error & { code?: string }) => typeof e.code === "string", bad);
  }
  assert.deepEqual(f.created, [], "no tab was created for a refused address");
});

class FakeWebSocket {
  readyState = 0;
  sent: string[] = [];
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  url: string;
  protocols?: string | string[];
  constructor(url: string, protocols?: string | string[]) {
    this.url = url;
    this.protocols = protocols;
  }
  send(d: string): void { this.sent.push(d); }
  close(): void { this.readyState = 3; }
  open(): void { this.readyState = 1; this.onopen?.({}); }
  say(o: unknown): void { this.onmessage?.({ data: JSON.stringify(o) }); }
  out(): any[] { return this.sent.map((s) => JSON.parse(s)); }
}

function client(extra: Record<string, unknown>) {
  const sockets: FakeWebSocket[] = [];
  const c = new BrowserSessionClient({
    nodeOrigin: "https://ryzen:4443",
    sessionToken: "tok",
    extVersion: "0.11.4",
    createWebSocket: (u, p) => { const w = new FakeWebSocket(u, p as string[]); sockets.push(w); return w as unknown as WebSocket; },
    getAttachedTabs: () => [],
    onSnapshot: async () => ({}),
    onAct: async () => ({}),
    ...extra,
  } as never);
  c.connect();
  sockets[0]!.open();
  return { c, ws: sockets[0]! };
}

test("open_tab: hello announces the open_tab capability when the extension can open tabs, and not when it cannot", () => {
  const withIt = client({ onOpenTab: async () => ({ tab_id: 1, title: "", url: "" }) });
  assert.ok(withIt.ws.out()[0].caps.includes("open_tab"));
  const without = client({});
  assert.ok(!(without.ws.out()[0].caps ?? []).includes("open_tab"));
});

test("open_tab: the request is answered with open_tab_result carrying the attached tab", async () => {
  const asked: string[] = [];
  const { ws } = client({ onOpenTab: async (r: { url: string }) => { asked.push(r.url); return { tab_id: 40, title: "Sign in", url: r.url }; } });
  ws.say({ type: "open_tab", req_id: "q1", url: "https://accounts.example.com/signin" });
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(asked, ["https://accounts.example.com/signin"]);
  const reply = ws.out().find((m) => m.type === "open_tab_result");
  assert.deepEqual(reply, { type: "open_tab_result", req_id: "q1", ok: true, tab: { tab_id: 40, title: "Sign in", url: "https://accounts.example.com/signin" } });
});

test("open_tab: a refused address is answered with ok false and the reason; an extension without the handler says so", async () => {
  const f = makeChrome();
  const driver = new DebuggerTabDriver({ chrome: f.chrome });
  const { ws } = client({ onOpenTab: (r: { url: string }) => openRealTab(f.chrome, driver, r.url, { sleep: noSleep }) });
  ws.say({ type: "open_tab", req_id: "q2", url: "ftp://x.example.com/" });
  await new Promise((r) => setTimeout(r, 5));
  const reply = ws.out().find((m) => m.type === "open_tab_result");
  assert.equal(reply.ok, false);
  assert.equal(reply.req_id, "q2");
  assert.match(reply.error.message, /ftp/i);
  assert.deepEqual(f.created, []);

  const old = client({});
  old.ws.say({ type: "open_tab", req_id: "q3", url: "https://a.example.com/" });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(old.ws.out().find((m) => m.type === "open_tab_result").ok, false);
});
