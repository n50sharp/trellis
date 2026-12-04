// D100 (Kheira v1.0.4): an out-of-date add-on is named plainly with how to update it.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { createBrowserExtHttp } from "./http.ts";
import { BrowserExtService, CURRENT_EXT_VERSION, extUpdateMessage } from "./service.ts";
import { acceptWebSocket } from "./ws.ts";

class FakeSocket {
  sent: string[] = [];
  closed = false;
  private msgCb: ((text: string) => void) | null = null;
  private closeCb: ((code: number) => void) | null = null;
  onMessage(fn: (text: string) => void): void {
    this.msgCb = fn;
  }
  onClose(fn: (code: number) => void): void {
    this.closeCb = fn;
  }
  say(msg: unknown): void {
    this.msgCb?.(JSON.stringify(msg));
  }
  send(text: string): boolean {
    if (this.closed) return false;
    this.sent.push(text);
    return true;
  }
  close(code = 1000): void {
    if (this.closed) return;
    this.closed = true;
    this.closeCb?.(code);
  }
}

test("D100: BrowserExtService.status and GET /mission/api/browser/status include current_ext_version and download", async () => {
  const svc = new BrowserExtService({ nodeId: "effibit01", requestTimeoutMs: 200 });
  const httpHandler = createBrowserExtHttp(svc);
  const srv = http.createServer((req, res) => {
    void httpHandler.handle(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  srv.on("upgrade", (req, sock, head) => {
    if (!httpHandler.upgrade(req, sock, head)) sock.destroy();
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  try {
    const addr = srv.address() as { port: number };
    const base = `http://127.0.0.1:${addr.port}`;
    const res = await fetch(`${base}/mission/api/browser/status`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.connected, false);
    assert.equal(body.current_ext_version, CURRENT_EXT_VERSION);
    assert.equal(body.download, "/get/trellis-browser-ext.zip");
    assert.equal(svc.status().current_ext_version, CURRENT_EXT_VERSION);
  } finally {
    svc.close();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

test("D100: extUpdateMessage names the browser and versions when connected add-on differs, and returns null when matching", () => {
  const mismatch = extUpdateMessage({
    connected: true,
    browser: "Edge",
    ext_version: "1.0.3",
    current_ext_version: "1.0.4",
  });
  assert.equal(
    mismatch,
    "Your Edge add-on is 1.0.3, Kheira is 1.0.4: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here",
  );

  assert.equal(
    extUpdateMessage({
      connected: true,
      browser: "Edge",
      ext_version: "1.0.4",
      current_ext_version: "1.0.4",
    }),
    null,
  );

  assert.equal(
    extUpdateMessage({
      connected: false,
      browser: "Edge",
      ext_version: "1.0.3",
      current_ext_version: "1.0.4",
    }),
    null,
  );
});

test("D100: when an add-on action fails on a connected add-on with another version, the error names the version mismatch and how to update", async () => {
  const svc = new BrowserExtService({ nodeId: "effibit01", requestTimeoutMs: 500 });
  try {
    const { ticket } = svc.issueTicket();
    const { session_token } = svc.pair(ticket);
    const ws = new FakeSocket();
    svc.connect(session_token, ws as unknown as ReturnType<typeof acceptWebSocket>);
    ws.say({ type: "hello", ext_version: "1.0.3", browser: "Edge", caps: ["open_tab", "shot", "attach_tab"] });
    ws.say({ type: "tab_attached", tab: { tab_id: 7, url: "https://example.com", title: "Example" } });
    const paneId = svc.list()[0]!.pane_id;
    // Simulate an add-on action failing
    const origSend = ws.send.bind(ws);
    ws.send = (text: string) => {
      const ok = origSend(text);
      const msg = JSON.parse(text) as { req_id?: string };
      if (msg.req_id) {
        queueMicrotask(() => {
          ws.say({ type: "act_result", req_id: msg.req_id, ok: false, error: { code: "E_INTERNAL", message: "click failed" } });
        });
      }
      return ok;
    };
    const actRes = await svc.act(paneId, "overlord", { kind: "click", ref: "e1" });
    assert.equal(actRes.ok, false);
    // names the running Kheira version (CURRENT_EXT_VERSION), so the test survives every release bump
    assert.ok(actRes.error!.message.includes(`Your Edge add-on is 1.0.3, Kheira is ${CURRENT_EXT_VERSION}: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here`), actRes.error!.message);
  } finally {
    svc.close();
  }
});
