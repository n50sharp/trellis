// R180 item 4 (Kheira v1.0.20; CHANGELOG R180): the owner's Ryzen add-on was still 1.0.14 (no keep-painting fix), so the attached tab
// froze at its start view and nothing on the canvas said why. The add-on says its version in its hello; now every attached tab carries
// the version (and browser) of the add-on it came through, so the canvas showing that tab can say the add-on is older than Kheira, and
// the page-wide status names the OLDEST connected add-on (a second, up-to-date add-on no longer hides the old one).
import assert from "node:assert/strict";
import { test } from "node:test";

import { BrowserExtService, CURRENT_EXT_VERSION } from "./service.ts";
import type { acceptWebSocket } from "./ws.ts";

class FakeSocket {
  private msgCb: ((text: string) => void) | null = null;
  closed = false;
  onMessage(fn: (text: string) => void): void { this.msgCb = fn; }
  onClose(_fn: (code: number) => void): void {}
  say(msg: unknown): void { this.msgCb?.(JSON.stringify(msg)); }
  send(_text: string): boolean { return !this.closed; }
  close(): void { this.closed = true; }
}

function connect(svc: BrowserExtService, version: string, browser: string, tabId: number, url: string) {
  const { ticket } = svc.issueTicket();
  const { session_token } = svc.pair(ticket);
  const ws = new FakeSocket();
  svc.connect(session_token, ws as unknown as ReturnType<typeof acceptWebSocket>);
  ws.say({ type: "hello", ext_version: version, browser, caps: ["open_tab", "shot", "attach_tab"] });
  ws.say({ type: "tab_attached", tab: { tab_id: tabId, url, title: "God's Eye View" } });
  return ws;
}

test("R180: each attached tab carries its add-on's version and browser; status names the oldest connected add-on", () => {
  const svc = new BrowserExtService({ nodeId: "n-ryzen", requestTimeoutMs: 200 });
  try {
    connect(svc, CURRENT_EXT_VERSION, "Edge", 7, "http://127.0.0.1:42003/");
    connect(svc, "1.0.14", "chrome", 9, "http://127.0.0.1:42003/#v=2");
    const tabs = svc.list();
    assert.equal(tabs.length, 2);
    const byVersion = Object.fromEntries(tabs.map((t) => [t.ext_version, t.ext_browser]));
    assert.deepEqual(byVersion, { [CURRENT_EXT_VERSION]: "Edge", "1.0.14": "chrome" });
    const s = svc.status();
    assert.equal(s.ext_version, "1.0.14", "the old add-on is the one the owner must hear about");
    assert.equal(s.browser, "chrome", "...named with its own browser");
  } finally {
    svc.close();
  }
});
