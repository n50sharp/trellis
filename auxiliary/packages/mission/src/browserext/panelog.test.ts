import assert from "node:assert/strict";
import { test } from "node:test";

import { createLogger, type LogRecord } from "../../../aux-sdk/src/log.ts";
import { BrowserExtService } from "./service.ts";
import type { WsConn } from "./ws.ts";

class FakeWs implements WsConn {
  closed = false;
  sent: Array<Record<string, any>> = [];
  private msg: ((t: string) => void) | null = null;
  private cls: (() => void) | null = null;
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

  onMessage(fn: (t: string) => void): void {
    this.msg = fn;
  }

  onClose(fn: () => void): void {
    this.cls = fn;
  }

  say(o: unknown): void {
    this.msg?.(JSON.stringify(o));
  }
}

function connectExt(svc: BrowserExtService, opts: { tabId?: number; url?: string } = {}): FakeWs {
  const paired = svc.pair(svc.issueTicket().ticket);
  const ws = new FakeWs();
  svc.connect(paired.session_token, ws);
  ws.say({ type: "hello", ext_version: "0.11.4", browser: "Chrome 140", caps: ["shot", "open_tab"] });
  ws.onNode = (m, w) => {
    if (m.type !== "open_tab") return;
    const tab = { tab_id: opts.tabId ?? 7, title: "Example", url: opts.url ?? m.url };
    w.say({ type: "tab_attached", tab });
    w.say({ type: "open_tab_result", req_id: m.req_id, ok: true, tab });
  };
  return ws;
}

test("openTab + tab_detached writes exactly one pane opened and one pane closed line with origin only", async () => {
  const records: LogRecord[] = [];
  const logger = createLogger({ sinks: [(r) => { if (r.msg === "pane opened" || r.msg === "pane closed") records.push(r); }] });
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000, log: logger as never });
  const ws = connectExt(svc, { tabId: 7, url: "https://example.com/secret/path?token=abc&foo=1" });

  const pane = await svc.openTab("https://example.com/secret/path?token=abc&foo=1");

  assert.equal(records.length, 1);
  assert.equal(records[0]!.level, "info");
  assert.equal(records[0]!.msg, "pane opened");
  assert.equal(records[0]!.source, "browser_ext");
  assert.equal(records[0]!.opened_by, "owner");
  assert.equal(records[0]!.pane_id, pane.pane_id);
  assert.equal(records[0]!.origin, "https://example.com");

  const openedSerialized = JSON.stringify(records);
  assert.equal(openedSerialized.includes("/secret/path"), false);
  assert.equal(openedSerialized.includes("token=abc"), false);
  assert.equal(openedSerialized.includes("foo=1"), false);

  ws.say({ type: "tab_detached", tab_id: 7 });

  assert.equal(records.length, 2);
  assert.equal(records[1]!.level, "info");
  assert.equal(records[1]!.msg, "pane closed");
  assert.equal(records[1]!.source, "browser_ext");
  assert.equal(records[1]!.closed_by, "owner tab close");
  assert.equal(records[1]!.pane_id, pane.pane_id);
  assert.equal(records[1]!.origin, "https://example.com");

  const closedSerialized = JSON.stringify(records);
  assert.equal(closedSerialized.includes("/secret/path"), false);
  assert.equal(closedSerialized.includes("token=abc"), false);
  assert.equal(closedSerialized.includes("foo=1"), false);

  svc.close();
});

test("attached tab (unprompted tab_attached) logs opened_by attached; releasePane logs closed_by api; close() logs closed_by restart", () => {
  const records: LogRecord[] = [];
  const logger = createLogger({ sinks: [(r) => { if (r.msg === "pane opened" || r.msg === "pane closed") records.push(r); }] });
  const svc = new BrowserExtService({ nodeId: "ryzen", requestTimeoutMs: 2000, log: logger as never });
  const ws = connectExt(svc);

  ws.say({ type: "tab_attached", tab: { tab_id: 8, title: "Dashboard", url: "https://app.example.org/dashboard?q=1" } });

  assert.equal(records.length, 1);
  assert.equal(records[0]!.level, "info");
  assert.equal(records[0]!.msg, "pane opened");
  assert.equal(records[0]!.source, "browser_ext");
  assert.equal(records[0]!.opened_by, "attached");
  assert.equal(records[0]!.origin, "https://app.example.org");

  const paneId = svc.list()[0]!.pane_id;
  assert.equal(svc.releasePane(paneId), true);

  assert.equal(records.length, 2);
  assert.equal(records[1]!.level, "info");
  assert.equal(records[1]!.msg, "pane closed");
  assert.equal(records[1]!.source, "browser_ext");
  assert.equal(records[1]!.closed_by, "api");
  assert.equal(records[1]!.pane_id, paneId);
  assert.equal(records[1]!.origin, "https://app.example.org");

  ws.say({ type: "tab_attached", tab: { tab_id: 9, title: "Other", url: "https://other.example.net/a/b" } });
  assert.equal(records.length, 3);
  const otherPaneId = svc.list()[0]!.pane_id;

  svc.close();

  assert.equal(records.length, 4);
  assert.equal(records[3]!.level, "info");
  assert.equal(records[3]!.msg, "pane closed");
  assert.equal(records[3]!.source, "browser_ext");
  assert.equal(records[3]!.closed_by, "restart");
  assert.equal(records[3]!.pane_id, otherPaneId);
  assert.equal(records[3]!.origin, "https://other.example.net");
});
