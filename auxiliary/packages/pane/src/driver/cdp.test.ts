import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { describe, test } from "node:test";

import { CdpClient, CdpError, type CdpParams } from "./cdp.ts";

function createPair() {
  const clientToServer = new PassThrough();
  const serverToClient = new PassThrough();
  const client = new CdpClient({ readable: serverToClient, writable: clientToServer }, { defaultTimeoutMs: 500 });

  const received: string[] = [];
  let buf = Buffer.alloc(0);
  const requests: Array<{ id: number; method: string; params?: CdpParams; sessionId?: string }> = [];
  const waiters: Array<(req: { id: number; method: string; params?: CdpParams; sessionId?: string }) => void> = [];

  clientToServer.on("data", (chunk: Buffer) => {
    buf = Buffer.concat([buf, chunk]);
    while (true) {
      const idx = buf.indexOf(0);
      if (idx === -1) break;
      const frame = buf.subarray(0, idx).toString("utf8");
      buf = buf.subarray(idx + 1);
      if (!frame) continue;
      received.push(frame);
      const parsed = JSON.parse(frame) as { id: number; method: string; params?: CdpParams; sessionId?: string };
      const w = waiters.shift();
      if (w) w(parsed);
      else requests.push(parsed);
    }
  });

  const nextRequest = () =>
    new Promise<{ id: number; method: string; params?: CdpParams; sessionId?: string }>((resolve) => {
      const existing = requests.shift();
      if (existing) resolve(existing);
      else waiters.push(resolve);
    });

  const sendRaw = (data: Buffer | string) => {
    serverToClient.write(data);
  };

  const sendMsg = (msg: unknown) => {
    serverToClient.write(`${JSON.stringify(msg)}\0`);
  };

  return { client, clientToServer, serverToClient, nextRequest, sendRaw, sendMsg, received };
}

describe("CdpClient (NUL-delimited duplex stream)", () => {
  test("sends NUL-delimited JSON commands and handles fragmented multi-byte UTF-8 responses", async () => {
    const { client, nextRequest, sendRaw } = createPair();

    const p1 = client.send<{ version: string }>("Browser.getVersion");
    const req1 = await nextRequest();
    assert.equal(req1.method, "Browser.getVersion");
    assert.equal(req1.id, 1);

    // Split a multi-byte UTF-8 character ("€" = E2 82 AC) across two chunks, plus two frames in one buffer.
    const full = Buffer.from(`${JSON.stringify({ id: 1, result: { version: "Headless€158" } })}\0`, "utf8");
    const splitAt = full.indexOf(0xe2) + 1; // right inside the 3-byte UTF-8 sequence
    sendRaw(full.subarray(0, splitAt));
    sendRaw(full.subarray(splitAt));

    const res1 = await p1;
    assert.equal(res1.version, "Headless€158");

    // Multiple messages in one chunk, including empty NUL separators.
    const p2 = client.send("DOM.enable");
    const p3 = client.send("Page.enable");
    const req2 = await nextRequest();
    const req3 = await nextRequest();
    sendRaw(
      `\0${JSON.stringify({ id: req2.id, result: { ok: 2 } })}\0\0${JSON.stringify({ id: req3.id, result: { ok: 3 } })}\0`,
    );
    assert.deepEqual(await p2, { ok: 2 });
    assert.deepEqual(await p3, { ok: 3 });

    client.close();
  });

  test("routes session commands and session-scoped events cleanly", async () => {
    const { client, nextRequest, sendMsg } = createPair();

    const s1 = client.session("sess-1");
    const s2 = client.session("sess-2");

    const s1Events: CdpParams[] = [];
    const s2Events: CdpParams[] = [];
    const rootEvents: Array<{ params: CdpParams; sessionId?: string }> = [];

    s1.on("Page.frameNavigated", (p) => s1Events.push(p));
    s2.on("Page.frameNavigated", (p) => s2Events.push(p));
    client.on("Page.frameNavigated", (params, sessionId) => rootEvents.push({ params, sessionId }));

    const callPromise = s1.send<{ frameTree: { frame: { id: string } } }>("Page.getFrameTree");
    const req = await nextRequest();
    assert.equal(req.sessionId, "sess-1");
    assert.equal(req.method, "Page.getFrameTree");

    sendMsg({ method: "Page.frameNavigated", sessionId: "sess-2", params: { url: "https://two.example" } });
    sendMsg({ method: "Page.frameNavigated", sessionId: "sess-1", params: { url: "https://one.example" } });
    sendMsg({ id: req.id, sessionId: "sess-1", result: { frameTree: { frame: { id: "F1" } } } });

    const res = await callPromise;
    assert.equal(res.frameTree.frame.id, "F1");
    assert.deepEqual(s1Events, [{ url: "https://one.example" }]);
    assert.deepEqual(s2Events, [{ url: "https://two.example" }]);
    assert.equal(rootEvents.length, 2);

    const waited = s2.waitForEvent("Page.loadEventFired", { timeoutMs: 200 });
    sendMsg({ method: "Page.loadEventFired", sessionId: "sess-1", params: { timestamp: 1 } });
    sendMsg({ method: "Page.loadEventFired", sessionId: "sess-2", params: { timestamp: 2 } });
    assert.deepEqual(await waited, { timestamp: 2 });

    client.close();
  });

  test("enforces per-call timeouts, aborts, protocol errors, and stream closure", async () => {
    const { client, nextRequest, sendMsg, serverToClient } = createPair();

    // Per-call timeout
    const timeoutCall = client.send("Runtime.evaluate", { expression: "while(true){}" }, { timeoutMs: 30 });
    await nextRequest();
    await assert.rejects(timeoutCall, (err: unknown) => err instanceof CdpError && err.code === "timeout");

    // Protocol error
    const protoCall = client.send("DOM.getBoxModel", { backendNodeId: 999 });
    const reqProto = await nextRequest();
    sendMsg({ id: reqProto.id, error: { code: -32000, message: "Could not compute box model." } });
    await assert.rejects(
      protoCall,
      (err: unknown) =>
        err instanceof CdpError &&
        err.code === "protocol_error" &&
        err.cdpCode === -32000 &&
        err.message.includes("Could not compute box model"),
    );

    // AbortSignal
    const ac = new AbortController();
    const abortCall = client.send("Page.navigate", { url: "https://shop.example" }, { signal: ac.signal, timeoutMs: 500 });
    await nextRequest();
    ac.abort();
    await assert.rejects(abortCall, (err: unknown) => err instanceof CdpError && err.code === "aborted");

    // Malformed JSON triggers error listener without dropping connection
    const parseErrors: Error[] = [];
    client.onError((err) => parseErrors.push(err));
    sendMsg("not-json");
    serverToClient.write("{broken\0");
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(parseErrors.length, 1);

    // Stream closure rejects pending calls with pane_closed
    const inFlight = client.send("Page.reload", {}, { timeoutMs: 1_000 });
    await nextRequest();
    serverToClient.end();
    await assert.rejects(inFlight, (err: unknown) => err instanceof CdpError && err.code === "pane_closed");
    await assert.rejects(client.send("Browser.getVersion"), (err: unknown) => err instanceof CdpError && err.code === "pane_closed");
  });
});
