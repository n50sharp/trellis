// An out-of-date add-on is named plainly with how to update it.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createBrowserExtHttp } from "./http.ts";
import { BrowserExtService, extUpdateMessage } from "./service.ts";
import { acceptWebSocket } from "./ws.ts";

/** Writes the release state GET /mission/api/version reads, so the Kheira side of the comparison is a known version. */
function seedRelease(dir: string, version: string): string {
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(path.join(dir, "aux"), { recursive: true });
  fs.writeFileSync(path.join(dir, "aux", "state.json"), JSON.stringify({ current: "slot1", slots: { slot1: { version } } }));
  return stateDir;
}

async function until(check: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(check(), what);
}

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-update-"));
  const stateDir = seedRelease(dir, "1.2.0");
  const svc = new BrowserExtService({ nodeId: "effibit01", requestTimeoutMs: 200, stateDir });
  await until(() => svc.status().current_ext_version === "1.2.0", "the release version is read from the release state");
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
    assert.equal(body.current_ext_version, "1.2.0");
    assert.equal(body.download, "/get/trellis-browser-ext.zip");
    assert.equal(svc.status().current_ext_version, "1.2.0");
  } finally {
    svc.close();
    await new Promise<void>((resolve) => srv.close(() => resolve()));
    fs.rmSync(dir, { recursive: true, force: true });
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
      connected: true,
      browser: "Edge",
      ext_version: "1.0.5",
      current_ext_version: "1.0.4",
    }),
    null,
    "a newer add-on is never told to reload",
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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-update-act-"));
  const svc = new BrowserExtService({ nodeId: "effibit01", requestTimeoutMs: 500, stateDir: seedRelease(dir, "1.2.0") });
  try {
    await until(() => svc.status().current_ext_version === "1.2.0", "the release version is read from the release state");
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
    // names the release version the node runs (the same source as /mission/api/version), so the line survives every release bump
    assert.ok(actRes.error!.message.includes("Your Edge add-on is 1.0.3, Kheira is 1.2.0: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here"), actRes.error!.message);
  } finally {
    svc.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
