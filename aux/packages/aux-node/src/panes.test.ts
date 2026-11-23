import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { startPanes, type PanesHandle } from "./panes.ts";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function startFakeCore(opts: { role: string; paneEnabled: boolean; liveEnabled?: boolean }): {
  socketPath: string;
  requests: Array<{ method: string; params: unknown }>;
  pushLive(msg: Record<string, unknown>): void;
  close(): Promise<void>;
} {
  const dir = makeTempDir("trellis-panes-");
  const socketPath = path.join(dir, "core.sock");
  const requests: Array<{ method: string; params: unknown }> = [];
  const liveSockets = new Set<net.Socket>();

  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    sock.on("data", (chunk) => {
      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      const nl = buf.indexOf(0x0a);
      if (nl === -1) return;
      const line = buf.subarray(0, nl).toString("utf8").trim();
      buf = buf.subarray(nl + 1);
      const req = JSON.parse(line) as { id: string | number; method: string; params?: unknown };
      requests.push({ method: req.method, params: req.params });

      if (req.method === "core.hello") {
        sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { api_versions: ["core.v1"], core_version: "test", node_id: "n-1", principal: "aux", role: opts.role } })}\n`);
        return;
      }
      if (req.method === "pane.cdp") {
        if (!opts.paneEnabled) {
          sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Method not found" } })}\n`);
        } else {
          sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32602, message: "pane.cdp: pane_id is required", data: { code: "E_BAD_REQUEST", message: "pane.cdp: pane_id is required" } } })}\n`);
        }
        return;
      }
      if (req.method === "live.subscribe") {
        if (!opts.liveEnabled) {
          sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Method not found" } })}\n`);
          return;
        }
        liveSockets.add(sock);
        sock.once("close", () => liveSockets.delete(sock));
        sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { subscribed: true } })}\n`);
        return;
      }
      if (req.method === "live.reply") {
        sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { ok: true } })}\n`);
        return;
      }
      if (req.method === "fleet.status") {
        sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { role: opts.role, node_id: "n-1", nodes: [] } })}\n`);
        return;
      }
      sock.write(`${JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "Method not found" } })}\n`);
    });
  });

  server.listen(socketPath);
  return {
    socketPath,
    requests,
    pushLive(msg: Record<string, unknown>) {
      const line = `${JSON.stringify(msg)}\n`;
      for (const s of liveSockets) s.write(line);
    },
    async close() {
      for (const s of liveSockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("startPanes", () => {
  const handles: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (handles.length > 0) {
      const fn = handles.pop()!;
      await fn();
    }
  });

  it("is a no-op when core client is null", async () => {
    const res = await startPanes({ core: null });
    assert.equal(res, undefined);
  });

  it("does not start A10 or canvas server on minion with [pane] disabled", async () => {
    const coreSrv = startFakeCore({ role: "minion", paneEnabled: false });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.socketPath });
    handles.push(() => client.close());

    const h = (await startPanes({ core: client })) as PanesHandle;
    handles.push(() => h.close());

    assert.equal(h.role, "minion");
    assert.equal(h.controller, null);
    assert.equal(h.canvas, null);
  });

  it("starts A10 on minion with [pane] enabled and replies to live.lease", async () => {
    const coreSrv = startFakeCore({ role: "minion", paneEnabled: true, liveEnabled: true });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.socketPath });
    handles.push(() => client.close());

    const h = (await startPanes({ core: client })) as PanesHandle;
    handles.push(() => h.close());

    assert.equal(h.role, "minion");
    assert.ok(h.controller !== null);
    assert.equal(h.canvas, null);

    // Push a live.lease for an unknown pane and verify live.reply is called with E_NOT_FOUND.
    const bodyB64 = Buffer.from(JSON.stringify({ pane_id: "missing-pane", op: "take_over", login: "cheng@example.com", role: "owner" })).toString("base64");
    coreSrv.pushLive({
      header: { kind: "live.lease", origin: "core", pane_id: "missing-pane", corr_id: "corr-1" },
      body: bodyB64,
    });

    await new Promise((r) => setTimeout(r, 80));
    const reply = coreSrv.requests.find((r) => r.method === "live.reply");
    assert.ok(reply, "expected live.reply call");
    assert.deepEqual((reply.params as { corr_id: string; payload: { ok: boolean; error: string } }).corr_id, "corr-1");
    assert.deepEqual((reply.params as { payload: { ok: boolean; error: string } }).payload, { ok: false, error: "E_NOT_FOUND" });
  });

  it("starts canvas server on overlord and A10 when [pane] is enabled", async () => {
    const coreSrv = startFakeCore({ role: "overlord", paneEnabled: true, liveEnabled: true });
    handles.push(() => coreSrv.close());
    const client = new CoreClient({ endpoint: coreSrv.socketPath });
    handles.push(() => client.close());
    const sockDir = makeTempDir("trellis-canvas-");
    const canvasSocketPath = path.join(sockDir, "canvas.sock");
    handles.push(async () => fs.rmSync(sockDir, { recursive: true, force: true }));

    const h = (await startPanes({ core: client, canvasSocketPath })) as PanesHandle;
    handles.push(() => h.close());

    assert.equal(h.role, "overlord");
    assert.ok(h.controller !== null);
    assert.ok(h.canvas !== null);
    assert.equal(fs.existsSync(canvasSocketPath), true);
  });
});
