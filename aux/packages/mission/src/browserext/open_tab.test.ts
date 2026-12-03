// R99a (v0.11.4): BrowserExtService.openTab. A paired session with the open_tab capability is asked to open the address and
// the new pane comes back; with none connected the machine's real browser is started and the service waits for the
// extension to connect; plain messages when it never does or when it is too old. Fake sockets, no live browser.
import assert from "node:assert/strict";
import { test } from "node:test";

import { BrowserExtService, type ExtPaneEvent } from "./service.ts";
import type { WsConn } from "./ws.ts";

const NOT_CONNECTED = "Started your browser, but the Kheira browser add-on did not connect. Install it and pair it once (Menu > Connect my browser), then try again.";
const TOO_OLD = "Update the Kheira browser add-on (reload it) to use Open in my real browser.";

class FakeWs implements WsConn {
  closed = false;
  sent: Array<Record<string, any>> = [];
  private msg: ((t: string) => void) | null = null;
  private cls: (() => void) | null = null;
  /** What the extension does when the node asks it something. */
  onNode: (m: Record<string, any>, ws: FakeWs) => void = () => {};
  send(text: string): boolean {
    const m = JSON.parse(text) as Record<string, any>;
    this.sent.push(m);
    queueMicrotask(() => this.onNode(m, this));
    return true;
  }
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cls?.();
  }
  onMessage(fn: (t: string) => void): void { this.msg = fn; }
  onClose(fn: () => void): void { this.cls = fn; }
  say(o: unknown): void { this.msg?.(JSON.stringify(o)); }
}

function newSvc(extra: { requestTimeoutMs?: number } = {}) {
  const events: ExtPaneEvent[] = [];
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: extra.requestTimeoutMs ?? 2000, onPane: (e) => events.push(e) });
  return { svc, events };
}

/** Pairs and connects a fake extension; `caps` undefined = an older extension that sends no caps. */
function connectExt(svc: BrowserExtService, o: { caps?: string[]; tabId?: number; ok?: boolean; error?: { code: string; message: string } } = {}): FakeWs {
  const paired = svc.pair(svc.issueTicket().ticket);
  const ws = new FakeWs();
  assert.ok(svc.canConnect(paired.session_token));
  svc.connect(paired.session_token, ws);
  ws.say({ type: "hello", ext_version: "0.11.4", browser: "Chrome 140", ...(o.caps ? { caps: o.caps } : {}) });
  ws.onNode = (m, w) => {
    if (m.type !== "open_tab") return;
    if (o.ok === false) {
      w.say({ type: "open_tab_result", req_id: m.req_id, ok: false, error: o.error ?? { code: "E_INTERNAL", message: "no" } });
      return;
    }
    const tab = { tab_id: o.tabId ?? 40, title: "Sign in", url: m.url };
    w.say({ type: "tab_attached", tab }); // as the extension does: attached first, then the result
    w.say({ type: "open_tab_result", req_id: m.req_id, ok: true, tab });
  };
  return ws;
}

test("openTab with a connected open_tab session: the extension is asked, the pane id is x-<tab>-<session>, no browser is launched", async () => {
  const { svc, events } = newSvc();
  const ws = connectExt(svc, { caps: ["shot", "open_tab"], tabId: 41 });
  let launched = 0;
  const pane = await svc.openTab("https://accounts.example.com/signin", { launchBrowser: async () => void launched++ });
  assert.equal(launched, 0);
  const asked = ws.sent.filter((m) => m.type === "open_tab");
  assert.equal(asked.length, 1);
  assert.equal(asked[0]!.url, "https://accounts.example.com/signin");
  assert.match(pane.pane_id, /^x-41-[0-9a-f]{6}$/);
  assert.equal(pane.source, "browser_ext");
  assert.equal(pane.url, "https://accounts.example.com/signin");
  assert.deepEqual(svc.list().map((p) => p.pane_id), [pane.pane_id]);
  assert.equal(events.filter((e) => e.type === "attached").length, 1, "one attached event, not two");
  svc.close();
});

test("openTab with no session: launchBrowser runs once, then a session that connects 2 s later gets open_tab", async () => {
  const { svc } = newSvc();
  let launched = 0;
  let ws: FakeWs | undefined;
  const t0 = Date.now();
  const p = svc.openTab("https://accounts.example.com/signin", {
    launchBrowser: async () => {
      launched++;
      setTimeout(() => { ws = connectExt(svc, { caps: ["open_tab"], tabId: 52 }); }, 2000);
    },
    waitMs: 10_000,
  });
  const pane = await p;
  assert.equal(launched, 1, "the browser is started once");
  assert.ok(Date.now() - t0 >= 1900, "it waited for the extension to connect");
  assert.equal(ws!.sent.filter((m) => m.type === "open_tab").length, 1);
  assert.match(pane.pane_id, /^x-52-[0-9a-f]{6}$/);
  svc.close();
});

test("openTab: a session that is paired but connects only after the launch is used (resumes by its saved token)", async () => {
  const { svc } = newSvc();
  // paired earlier, the browser was closed (socket ended): the saved token must still open a new socket
  const first = connectExt(svc, { caps: ["open_tab"] });
  const token = [...(svc as any).sessions.keys()][0] as string;
  first.close();
  assert.equal(svc.list().length, 0);
  assert.ok(svc.canConnect(token), "the saved token connects again after the browser was closed");
  let second: FakeWs | undefined;
  const pane = await svc.openTab("https://x.example.com/", {
    launchBrowser: async () => {
      setTimeout(() => {
        second = new FakeWs();
        svc.connect(token, second);
        second.say({ type: "hello", ext_version: "0.11.4", browser: "Chrome 140", caps: ["open_tab"] });
        second.onNode = (m, w) => {
          if (m.type !== "open_tab") return;
          const tab = { tab_id: 60, title: "X", url: m.url };
          w.say({ type: "tab_attached", tab });
          w.say({ type: "open_tab_result", req_id: m.req_id, ok: true, tab });
        };
      }, 50);
    },
    waitMs: 5000,
  });
  assert.match(pane.pane_id, /^x-60-/);
  svc.close();
});

test("openTab with no session that ever connects: the plain 'did not connect' message after the wait", async () => {
  const { svc } = newSvc();
  let launched = 0;
  await assert.rejects(
    svc.openTab("https://accounts.example.com/signin", { launchBrowser: async () => void launched++, waitMs: 200 }),
    (e: Error & { code?: string }) => e.name === "BrowserExtError" && e.message === NOT_CONNECTED,
  );
  assert.equal(launched, 1);
  svc.close();
});

test("openTab: an older extension (connected, no open_tab cap) is told to update; no browser is launched", async () => {
  const { svc } = newSvc();
  connectExt(svc, { caps: ["shot", "learn"] });
  let launched = 0;
  await assert.rejects(
    svc.openTab("https://accounts.example.com/signin", { launchBrowser: async () => void launched++, waitMs: 200 }),
    (e: Error) => e.message === TOO_OLD,
  );
  assert.equal(launched, 0);
  // one that sends no caps at all (the oldest) is the same
  const b = newSvc();
  connectExt(b.svc, {});
  await assert.rejects(b.svc.openTab("https://a.example.com/", { waitMs: 100 }), (e: Error) => e.message === TOO_OLD);
  svc.close();
  b.svc.close();
});

test("openTab: only http and https; ftp:// and others are refused before anything is launched or sent", async () => {
  const { svc } = newSvc();
  const ws = connectExt(svc, { caps: ["open_tab"] });
  let launched = 0;
  for (const bad of ["ftp://files.example.com/a", "file:///etc/passwd", "javascript:alert(1)", "not a url", ""]) {
    await assert.rejects(svc.openTab(bad, { launchBrowser: async () => void launched++ }), (e: Error & { code?: string }) => e.name === "BrowserExtError" && /http/i.test(e.message), bad);
  }
  assert.equal(launched, 0);
  assert.equal(ws.sent.filter((m) => m.type === "open_tab").length, 0);
  svc.close();
});

test("openTab: when the launcher fails its plain message is passed through and nothing is waited for", async () => {
  const { svc } = newSvc();
  const t0 = Date.now();
  await assert.rejects(
    svc.openTab("https://a.example.com/", { launchBrowser: async () => { throw new Error("No desktop browser on this machine"); }, waitMs: 5000 }),
    (e: Error & { code?: string }) => e.name === "BrowserExtError" && e.message === "No desktop browser on this machine",
  );
  assert.ok(Date.now() - t0 < 1000);
  svc.close();
});

test("openTab: the extension refusing or failing is reported with its own message; no answer in time is a timeout", async () => {
  const a = newSvc();
  connectExt(a.svc, { caps: ["open_tab"], ok: false, error: { code: "approval_denied", message: "Blocked navigation protocol: ftp:" } });
  await assert.rejects(a.svc.openTab("https://a.example.com/"), (e: Error & { code?: string }) => e.code === "approval_denied" && /Blocked navigation/.test(e.message));
  a.svc.close();

  const b = newSvc({ requestTimeoutMs: 100 });
  const ws = connectExt(b.svc, { caps: ["open_tab"] });
  ws.onNode = () => {}; // never answers
  await assert.rejects(b.svc.openTab("https://a.example.com/"), (e: Error & { code?: string }) => e.code === "timeout");
  b.svc.close();
});

test("openTab: the browser closing while the tab opens fails the call (not a hang)", async () => {
  const { svc } = newSvc();
  const ws = connectExt(svc, { caps: ["open_tab"] });
  ws.onNode = (_m, w) => w.close();
  await assert.rejects(svc.openTab("https://a.example.com/"), (e: Error & { code?: string }) => e.code === "detached");
  svc.close();
});

test("D72: releasePane asks the add-on to detach the tab (tab_id a number) and drops the pane; an unknown pane is false", async () => {
  const { svc, events } = newSvc();
  const ws = connectExt(svc, { caps: ["open_tab"], tabId: 52 });
  const pane = await svc.openTab("https://app.example/start");
  assert.equal(svc.list().length, 1);
  assert.equal(svc.releasePane(pane.pane_id), true);
  const det = ws.sent.filter((m) => m.type === "detach_tab");
  assert.equal(det.length, 1);
  assert.equal(det[0]!.tab_id, 52);
  assert.equal(typeof det[0]!.tab_id, "number");
  assert.deepEqual(svc.list(), []);
  const gone = events.filter((e) => e.type === "detached");
  assert.equal(gone.length, 1);
  assert.deepEqual(gone[0], { type: "detached", pane_id: pane.pane_id, reason: "released" });
  assert.equal(svc.releasePane(pane.pane_id), false, "already released");
  assert.equal(svc.releasePane("x-1-nope"), false);
  svc.close();
});
