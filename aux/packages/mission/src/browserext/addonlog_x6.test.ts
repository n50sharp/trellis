// X6 (Edge gone + add-on lifecycle log): BrowserExtService logs "browser add-on connected" on hello and
// "browser add-on disconnected" once on disconnect, with browser, ext_version, tabs (and reason on disconnect)
// and no url or page text. Real http server + real WebSocket over loopback.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";

import type { LogFields, LogLevel } from "../../../aux-sdk/src/log.ts";
import { createBrowserExtHttp } from "./http.ts";
import { BrowserExtService } from "./service.ts";

interface CapturedLog {
  level: LogLevel;
  msg: string;
  fields: LogFields | undefined;
}

async function until(fn: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() >= deadline) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

test("x6: BrowserExtService logs browser add-on connected and disconnected once with no url or page text", async () => {
  const logs: CapturedLog[] = [];
  const log = {
    debug: (msg: string, fields?: LogFields) => void logs.push({ level: "debug", msg, fields }),
    info: (msg: string, fields?: LogFields) => void logs.push({ level: "info", msg, fields }),
    warn: (msg: string, fields?: LogFields) => void logs.push({ level: "warn", msg, fields }),
    error: (msg: string, fields?: LogFields) => void logs.push({ level: "error", msg, fields }),
  };

  const svc = new BrowserExtService({ nodeId: "effibit01", requestTimeoutMs: 1000, log });
  const h = createBrowserExtHttp(svc);
  const server = http.createServer((req, res) => {
    void h.handle(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!h.upgrade(req, socket, head)) socket.destroy();
  });

  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;

  try {
    const tRes = await fetch(`http://${base}/mission/api/browser/ticket`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const { ticket } = (await tRes.json()) as { ticket: string };
    const pRes = await fetch(`http://${base}/mission/api/browser/pair`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    assert.equal(pRes.status, 200);
    const { session_token } = (await pRes.json()) as { session_token: string };

    const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${session_token}`]);
    await new Promise<void>((res, rej) => {
      ws.onopen = () => res();
      ws.onerror = () => rej(new Error("ws failed"));
    });

    ws.send(JSON.stringify({ type: "hello", browser: "Microsoft Edge", ext_version: "1.0.14", caps: ["open_tab"] }));

    await until(() => logs.some((l) => l.level === "info" && l.msg === "browser add-on connected"));

    const connected = logs.filter((l) => l.level === "info" && l.msg === "browser add-on connected");
    assert.equal(connected.length, 1);
    assert.equal(connected[0]!.fields?.browser, "Microsoft Edge");
    assert.equal(connected[0]!.fields?.ext_version, "1.0.14");
    assert.equal(connected[0]!.fields?.tabs, 0);
    assert.equal(connected[0]!.fields?.url, undefined);
    assert.equal(connected[0]!.fields?.text, undefined);

    ws.close();
    await until(() => logs.some((l) => l.level === "info" && l.msg === "browser add-on disconnected"));

    const disconnected = logs.filter((l) => l.level === "info" && l.msg === "browser add-on disconnected");
    assert.equal(disconnected.length, 1);
    assert.equal(disconnected[0]!.fields?.reason, "disconnected");
    assert.equal(disconnected[0]!.fields?.browser, "Microsoft Edge");
    assert.equal(disconnected[0]!.fields?.ext_version, "1.0.14");
    assert.equal(disconnected[0]!.fields?.tabs, 0);
    assert.equal(disconnected[0]!.fields?.url, undefined);
    assert.equal(disconnected[0]!.fields?.text, undefined);

    svc.close();
    await new Promise((r) => setTimeout(r, 30));

    const disconnectedAfterClose = logs.filter((l) => l.level === "info" && l.msg === "browser add-on disconnected");
    assert.equal(disconnectedAfterClose.length, 1, "svc.close() after disconnect must not emit a second disconnected line");
  } finally {
    svc.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  }
});
