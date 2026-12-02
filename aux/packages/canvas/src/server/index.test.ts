import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, test } from "node:test";

import { parseFrameStream } from "../../static/lib/stream-parser.mjs";

const tempDirs: string[] = [];

function makeTempDir(prefix = "tc-"): string {
  // Keep Unix domain socket paths well below Linux's 107-byte sun_path limit.
  const base = process.platform === "win32" ? os.tmpdir() : "/tmp";
  const dir = fs.mkdtempSync(path.join(base, prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

interface PublishedWatch {
  to: string;
  header: Record<string, unknown>;
  body: Record<string, unknown>;
}

interface FakeCoreHandle {
  endpoint: string;
  watches: PublishedWatch[];
  pushLive(msg: {
    from?: string;
    subject?: string;
    header: Record<string, unknown>;
    body?: Uint8Array | Record<string, unknown>;
  }): void;
  setFleetNodes(nodes: Array<{ node_id: string; host: string; os?: string; state?: string }>): void;
  close(): Promise<void>;
}

function startFakeCore(endpoint: string): Promise<FakeCoreHandle> {
  const allSockets = new Set<net.Socket>();
  const subscribers = new Set<net.Socket>();
  const watches: PublishedWatch[] = [];
  let fleetNodes = [
    { node_id: "m-1", host: "minion-alpha", os: "linux", state: "active" },
    { node_id: "m-2", host: "minion-beta", os: "linux", state: "active" },
  ];

  const handleHttpOnSocket = (socket: net.Socket, initialChunk: Buffer): void => {
    const httpServer = http.createServer((req, res) => {
      const url = new URL(req.url || "/", "http://core.local");
      if (req.method === "POST" && (url.pathname === "/live.publish" || url.pathname === "/live/publish")) {
        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const rawBody = Buffer.concat(chunks);
          const rawHdr = req.headers["trellis-live-req"];
          if (typeof rawHdr !== "string") {
            res.writeHead(400, { "Content-Type": "application/json", Connection: "close" });
            res.end(JSON.stringify({ error: { code: "E_BAD_REQUEST", message: "missing Trellis-Live-Req" } }));
            return;
          }
          const hdr = JSON.parse(rawHdr) as Record<string, unknown>;
          const to = url.searchParams.get("to") || String(req.headers["trellis-live-to"] || "");
          if (hdr.body_sha256) {
            const want = "sha256:" + createHash("sha256").update(rawBody).digest("hex");
            assert.equal(hdr.body_sha256, want);
          }
          watches.push({
            to,
            header: hdr,
            body: rawBody.length > 0 ? (JSON.parse(rawBody.toString("utf8")) as Record<string, unknown>) : {},
          });
          res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
          res.end(JSON.stringify({ ok: true, dropped: false }));
        });
        return;
      }
      res.writeHead(404, { Connection: "close" });
      res.end();
    });
    httpServer.emit("connection", socket);
    socket.unshift(initialChunk);
  };

  const server = net.createServer((socket) => {
    allSockets.add(socket);
    let decided = false;
    let buf = Buffer.alloc(0);

    const onData = (chunk: Buffer): void => {
      if (!decided) {
        decided = true;
        const head = chunk.subarray(0, 8).toString("ascii");
        if (
          head.startsWith("POST ") ||
          head.startsWith("GET ") ||
          head.startsWith("HEAD ") ||
          head.startsWith("PUT ")
        ) {
          socket.removeListener("data", onData);
          handleHttpOnSocket(socket, chunk);
          return;
        }
      }

      buf = buf.length === 0 ? chunk : Buffer.concat([buf, chunk]);
      let nl: number;
      while ((nl = buf.indexOf(0x0a)) !== -1) {
        const line = buf.subarray(0, nl).toString("utf8").trim();
        buf = buf.subarray(nl + 1);
        if (!line) continue;
        const req = JSON.parse(line) as { id: string | number; method: string; params?: Record<string, unknown> };
        if (req.method === "fleet.status") {
          socket.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: req.id,
              result: {
                role: "overlord",
                epoch: 1,
                state: "active",
                link: "up",
                outbox_depth: 0,
                nodes: fleetNodes,
              },
            }) + "\n",
          );
        } else if (req.method === "live.subscribe") {
          socket.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: req.id,
              result: { subscribed: true },
            }) + "\n",
          );
          subscribers.add(socket);
        } else {
          socket.write(
            JSON.stringify({
              jsonrpc: "2.0",
              id: req.id,
              error: { code: -32601, message: "unknown method", data: { code: "E_NOT_FOUND" } },
            }) + "\n",
          );
        }
      }
    };

    socket.on("data", onData);
    socket.on("close", () => {
      allSockets.delete(socket);
      subscribers.delete(socket);
    });
    socket.on("error", () => {
      allSockets.delete(socket);
      subscribers.delete(socket);
    });
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(endpoint, () => {
      resolve({
        endpoint,
        watches,
        pushLive(msg) {
          let bodyB64 = "";
          if (msg.body instanceof Uint8Array) {
            bodyB64 = Buffer.from(msg.body).toString("base64");
          } else if (msg.body && typeof msg.body === "object") {
            bodyB64 = Buffer.from(JSON.stringify(msg.body), "utf8").toString("base64");
          }
          const line =
            JSON.stringify({
              subject: msg.subject,
              from: msg.from ?? msg.header.sender ?? "m-1",
              header: msg.header,
              ...(bodyB64 ? { body: bodyB64 } : {}),
            }) + "\n";
          for (const sub of subscribers) {
            if (!sub.destroyed && sub.writable) {
              sub.write(line);
            }
          }
        },
        setFleetNodes(nodes) {
          fleetNodes = nodes;
        },
        close() {
          for (const s of allSockets) s.destroy();
          return new Promise<void>((res) => server.close(() => res()));
        },
      });
    });
  });
}

function httpGetUnix(
  socketPath: string,
  reqPath: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, agent: false, path: reqPath, method: "GET", headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (c: Buffer) => chunks.push(c));
      res.on("end", () => {
        resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) });
      });
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end();
  });
}

function openStreamUnix(
  socketPath: string,
  reqPath: string,
): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  stream: ReadableStream<Uint8Array>;
  abort: () => void;
}> {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, agent: false, path: reqPath, method: "GET" }, (res) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          res.on("data", (chunk: Buffer) => controller.enqueue(new Uint8Array(chunk)));
          res.on("end", () => {
            try {
              controller.close();
            } catch {
              // ignore if cancelled
            }
          });
          res.on("error", (err) => {
            try {
              controller.error(err);
            } catch {
              // ignore
            }
          });
        },
        cancel() {
          req.destroy();
        },
      });
      resolve({
        status: res.statusCode ?? 0,
        headers: res.headers,
        stream,
        abort: () => req.destroy(),
      });
    });
    req.on("error", reject);
    req.end();
  });
}

async function waitFor(fn: () => boolean, timeoutMs = 2000, label = "condition"): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error(`timed out waiting for ${label}`);
}

test("resolves canvas socket path from aux.toml config and creates 0600 socket", async () => {
  const dir = makeTempDir();
  const cfgDir = path.join(dir, "config");
  fs.mkdirSync(cfgDir, { recursive: true });
  const configuredSock = path.join(dir, "run", "my-canvas.sock");
  fs.writeFileSync(path.join(cfgDir, "aux.toml"), `schema_version = 1\n[canvas]\nsocket = "${configuredSock}"\n`);

  const mod = await import("./index.ts");
  assert.equal(mod.resolveCanvasSocketPath({ configDir: cfgDir }), configuredSock);

  const core = await startFakeCore(path.join(dir, "core.sock"));
  const srv = await mod.startCanvasServer({
    coreEndpoint: core.endpoint,
    configDir: cfgDir,
  });
  try {
    assert.equal(srv.socketPath, configuredSock);
    const st = fs.statSync(configuredSock);
    assert.equal(st.mode & 0o777, 0o600);
  } finally {
    await srv.close();
    await core.close();
  }
});

test("serves static/, /api/panes with fleet.status + Trellis-Login display text, and /api/<node>/<pane>/steps", async () => {
  const dir = makeTempDir();
  const core = await startFakeCore(path.join(dir, "core.sock"));
  const canvasSock = path.join(dir, "canvas.sock");
  const { startCanvasServer } = await import("./index.ts");
  const srv = await startCanvasServer({
    coreEndpoint: core.endpoint,
    socketPath: canvasSock,
  });

  try {
    // Wait for live.subscribe to connect before pushing live messages.
    await waitFor(() => true);
    await new Promise((r) => setTimeout(r, 40));

    // Serve static files
    const libRes = await httpGetUnix(canvasSock, "/lib/stream-parser.mjs");
    assert.equal(libRes.status, 200);
    assert.match(String(libRes.headers["content-type"]), /javascript/);
    assert.match(libRes.body.toString("utf8"), /FrameStreamParser/);

    const travRes = await httpGetUnix(canvasSock, "/../package.json");
    assert.ok(travRes.status === 403 || travRes.status === 404);

    // Push verified overlay items (nav, lease, action, action_update) and frame
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.overlay",
        sender: "m-1",
        pane_id: "p-01",
        seq: 1,
        t_ms: 50,
        body_type: "application/json",
      },
      body: { item: "nav", t_ms: 50, origin: "http://shop.local", path: "/orders", title: "Shop Orders" },
    });
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.overlay",
        sender: "m-1",
        pane_id: "p-01",
        seq: 2,
        t_ms: 60,
        body_type: "application/json",
      },
      body: { item: "lease", t_ms: 60, state: "agent", holder: "agent:coder", lease_id: "l-1", event_id: "ev-lease-1" },
    });
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.overlay",
        sender: "m-1",
        pane_id: "p-01",
        seq: 3,
        t_ms: 100,
        body_type: "application/json",
      },
      body: {
        item: "action",
        event_id: "ev-act-1",
        step: 1,
        t_ms: 100,
        actor: "agent",
        kind: "type",
        tier: "ax",
        label: 'textbox "Password"',
        summary: "Typed into Password",
        text_preview: "supersecret",
        chars: 11,
        secret: true,
        irreversible: false,
        result: "ok",
      },
    });
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.overlay",
        sender: "m-1",
        pane_id: "p-01",
        seq: 4,
        t_ms: 200,
        body_type: "application/json",
      },
      body: {
        item: "action",
        event_id: "ev-act-2",
        step: 2,
        t_ms: 200,
        actor: "agent",
        kind: "click",
        tier: "ax",
        label: 'button "Delete order"',
        summary: "Delete order #42",
        secret: false,
        irreversible: true,
        approval_request_id: "apr-99",
        result: "waiting",
      },
    });
    core.pushLive({
      from: "m-2",
      header: {
        v: 1,
        kind: "live.frame",
        sender: "m-2",
        pane_id: "p-02",
        seq: 1,
        t_ms: 300,
        profile: "full",
        source: "cdp",
        w: 1280,
        h: 720,
        css_w: 1280,
        css_h: 720,
        scale: 1,
        scroll_x: 0,
        scroll_y: 0,
        quality: 70,
        step: 0,
        masked: 0,
        lease: { state: "human", holder: "cheng@example.com" },
        body_type: "image/jpeg",
      },
      body: new Uint8Array([0xff, 0xd8, 0xff, 0xd9]),
    });

    await waitFor(() => srv.cache.listPanes().length === 2, 2000, "2 cached panes");

    const panesRes = await httpGetUnix(canvasSock, "/api/panes", { "Trellis-Login": "cheng@example.com" });
    assert.equal(panesRes.status, 200);
    const panesJson = JSON.parse(panesRes.body.toString("utf8")) as {
      login: string;
      panes: Array<{
        node_id: string;
        node_name: string;
        pane_id: string;
        title?: string;
        origin?: string;
        lease: { state: string; holder: string };
        pending_approval?: { approval_request_id?: string } | null;
      }>;
    };
    assert.equal(panesJson.login, "cheng@example.com");
    assert.equal(panesJson.panes.length, 2);

    const p1 = panesJson.panes.find((p) => p.pane_id === "p-01")!;
    assert.equal(p1.node_id, "m-1");
    assert.equal(p1.node_name, "minion-alpha");
    assert.equal(p1.origin, "http://shop.local");
    assert.equal(p1.title, "Shop Orders");
    assert.equal(p1.lease.state, "agent");
    assert.equal(p1.lease.holder, "agent:coder");
    assert.equal(p1.pending_approval?.approval_request_id, "apr-99");

    const p2 = panesJson.panes.find((p) => p.pane_id === "p-02")!;
    assert.equal(p2.node_name, "minion-beta");
    assert.equal(p2.lease.state, "human");

    // Check /api/m-1/p-01/steps
    const stepsRes = await httpGetUnix(canvasSock, "/api/m-1/p-01/steps");
    assert.equal(stepsRes.status, 200);
    const stepsJson = JSON.parse(stepsRes.body.toString("utf8")) as {
      steps: Array<{ event_id: string; step: number; text_preview?: string; result: string; approval_state?: string }>;
    };
    assert.equal(stepsJson.steps.length, 2);
    assert.equal(stepsJson.steps[0].step, 1);
    assert.equal(stepsJson.steps[0].text_preview, "••••");
    assert.equal(stepsJson.steps[1].result, "waiting");

    // Apply action_update -> pending approval clears and step updates
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.overlay",
        sender: "m-1",
        pane_id: "p-01",
        seq: 5,
        t_ms: 400,
        body_type: "application/json",
      },
      body: { item: "action_update", event_id: "ev-act-2", step: 2, t_ms: 400, result: "ok", approval_state: "approved" },
    });
    await waitFor(
      () => srv.cache.getSteps("m-1", "p-01").find((s) => s.event_id === "ev-act-2")?.result === "ok",
      2000,
      "action_update applied",
    );
    const stepsAfter = JSON.parse((await httpGetUnix(canvasSock, "/api/m-1/p-01/steps")).body.toString("utf8"));
    assert.equal(stepsAfter.steps[1].approval_state, "approved");
  } finally {
    await srv.close();
    await core.close();
  }
});

test("stream framing (frame, overlay, withheld), newest-wins per viewer, and live.watch 5s cadence", async () => {
  const dir = makeTempDir();
  const core = await startFakeCore(path.join(dir, "core.sock"));
  const canvasSock = path.join(dir, "canvas.sock");
  const { startCanvasServer } = await import("./index.ts");
  const srv = await startCanvasServer({
    coreEndpoint: core.endpoint,
    socketPath: canvasSock,
    watchIntervalMs: 40,
    watchTtlMs: 15000,
  });

  try {
    await new Promise((r) => setTimeout(r, 40));

    const conn = await openStreamUnix(canvasSock, "/m-1/p-10/stream");
    assert.equal(conn.status, 200);

    // Wait for initial live.watch + at least 2 renewals
    await waitFor(() => core.watches.length >= 3, 2000, "live.watch cadence");
    assert.equal(core.watches[0].to, "m-1");
    assert.equal(core.watches[0].header.kind, "live.watch");
    assert.equal(core.watches[0].body.pane_id, "p-10");
    assert.equal(core.watches[0].body.profile, "full");
    assert.ok(typeof core.watches[0].body.viewer_id === "string" && core.watches[0].body.viewer_id.length > 0);
    assert.ok(Date.parse(String(core.watches[0].body.until)) > Date.now() + 5000);

    // Push frame, overlay, withheld for m-1/p-10, plus a frame for another pane (must be filtered out)
    const jpg1 = new Uint8Array([0xff, 0xd8, 1, 2, 3]);
    core.pushLive({
      from: "m-2",
      header: {
        v: 1,
        kind: "live.frame",
        sender: "m-2",
        pane_id: "p-10",
        seq: 1,
        t_ms: 10,
        profile: "full",
        source: "cdp",
        w: 100,
        h: 100,
        css_w: 100,
        css_h: 100,
        scale: 1,
        scroll_x: 0,
        scroll_y: 0,
        quality: 70,
        step: 0,
        masked: 0,
        lease: { state: "agent", holder: "agent:a" },
        body_type: "image/jpeg",
      },
      body: jpg1,
    });
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.frame",
        sender: "m-1",
        pane_id: "p-10",
        seq: 1,
        t_ms: 100,
        profile: "full",
        source: "cdp",
        w: 1280,
        h: 720,
        css_w: 1280,
        css_h: 720,
        scale: 1,
        scroll_x: 0,
        scroll_y: 0,
        quality: 70,
        step: 1,
        masked: 0,
        lease: { state: "agent", holder: "agent:a" },
        body_type: "image/jpeg",
      },
      body: jpg1,
    });
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.overlay",
        sender: "m-1",
        pane_id: "p-10",
        seq: 2,
        t_ms: 110,
        body_type: "application/json",
      },
      body: { item: "nav", t_ms: 110, origin: "http://shop.local", path: "/cart", title: "Cart" },
    });
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.overlay",
        sender: "m-1",
        pane_id: "p-10",
        seq: 3,
        t_ms: 115,
        body_type: "application/json",
      },
      body: {
        item: "action",
        event_id: "ev-type-3",
        step: 3,
        t_ms: 115,
        actor: "agent",
        kind: "type",
        tier: "ax",
        label: 'textbox "Search"',
        summary: "s",
        chars: 5,
        secret: false,
        irreversible: false,
        result: "ok",
      },
    });
    core.pushLive({
      from: "m-1",
      header: {
        v: 1,
        kind: "live.withheld",
        sender: "m-1",
        pane_id: "p-10",
        seq: 4,
        t_ms: 120,
        body_type: "application/json",
      },
      body: { pane_id: "p-10", seq: 4, t_ms: 120, reason: "mask_unknown" },
    });

    const received: Array<{ header: Record<string, unknown>; body: Uint8Array }> = [];
    const readerPromise = (async () => {
      for await (const msg of parseFrameStream(conn.stream)) {
        received.push(msg);
        if (received.length >= 4) {
          conn.abort();
          break;
        }
      }
    })().catch(() => {});

    await waitFor(() => received.length >= 4, 2000, "4 framed stream messages");
    conn.abort();
    await readerPromise;

    assert.equal(received[0].header.kind, "live.frame");
    assert.equal(received[0].header.pane_id, "p-10");
    assert.equal(received[0].header.t_ms, 100);
    assert.deepEqual(received[0].body, jpg1);

    assert.equal(received[1].header.kind, "live.overlay");
    assert.deepEqual(received[1].header.overlay, {
      item: "nav",
      t_ms: 110,
      origin: "http://shop.local",
      path: "/cart",
      title: "Cart",
    });
    assert.equal(received[1].body.byteLength, 0);

    assert.equal(received[2].header.kind, "live.overlay");
    const actionOverlay = received[2].header.overlay as Record<string, unknown>;
    assert.equal(actionOverlay.item, "action");
    assert.equal(actionOverlay.kind, "type");
    assert.equal(actionOverlay.chars, 5);
    assert.equal(actionOverlay.label, 'textbox "Search"');
    const { StepListModel } = await import("../../static/lib/step-list.mjs");
    const stepModel = new StepListModel();
    const applied = stepModel.apply(actionOverlay);
    assert.equal(applied?.text, "3. Typed 5 characters into Search");
    assert.equal(received[2].body.byteLength, 0);

    assert.equal(received[3].header.kind, "live.withheld");
    assert.equal(received[3].header.reason, "mask_unknown");
    assert.equal(received[3].body.byteLength, 0);

    // Ensure watch stops after disconnect
    const countAfterClose = core.watches.length;
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(core.watches.length <= countAfterClose + 1, "live.watch stopped after stream close");
  } finally {
    await srv.close();
    await core.close();
  }
});

test("newest frame wins per viewer when a viewer is backpressured", async () => {
  const dir = makeTempDir();
  const core = await startFakeCore(path.join(dir, "core.sock"));
  const canvasSock = path.join(dir, "canvas.sock");

  const { FrameQueue } = await import("./stream.ts");
  const written: Array<{ header: Record<string, unknown>; body: Uint8Array }> = [];
  let allowDrain: (() => void) | null = null;
  let drainCalls = 0;

  const fakeRes = {
    destroyed: false,
    writableEnded: false,
    once(_ev: string, cb: () => void) {
      allowDrain = cb;
    },
    off() {},
    write(chunk: Uint8Array) {
      // Capture via FrameStreamParser in test
      written.push({ header: {}, body: new Uint8Array(chunk) });
      // First write triggers backpressure!
      if (drainCalls === 0) {
        drainCalls += 1;
        return false;
      }
      return true;
    },
  };

  const q = new FrameQueue(fakeRes as unknown as http.ServerResponse);
  const frameHeader = (seq: number) => ({
    kind: "live.frame",
    pane_id: "p-1",
    seq,
    t_ms: seq * 10,
  });

  // Push frame 1 -> starts writing, blocks on drain
  q.pushFrame(frameHeader(1), new Uint8Array([1]));
  assert.equal(written.length, 1);

  // While blocked on drain, push frames 2, 3, 4 and an overlay item
  q.pushFrame(frameHeader(2), new Uint8Array([2]));
  q.pushFrame(frameHeader(3), new Uint8Array([3]));
  q.pushOverlay({
    kind: "live.overlay",
    pane_id: "p-1",
    body_len: 0,
    overlay: { item: "nav", t_ms: 35, origin: "http://x", path: "/" },
  });
  q.pushFrame(frameHeader(4), new Uint8Array([4]));

  // Release drain -> overlay + ONLY newest frame (seq 4) should be written, frames 2 & 3 dropped!
  assert.ok(allowDrain);
  allowDrain!();
  await new Promise((r) => setTimeout(r, 10));

  const combined = Buffer.concat(written.map((w) => Buffer.from(w.body)));
  const parsed: Array<{ header: Record<string, unknown>; body: Uint8Array }> = [];
  const { FrameStreamParser } = await import("../../static/lib/stream-parser.mjs");
  const parser = new FrameStreamParser();
  parsed.push(...parser.push(new Uint8Array(combined)));
  parser.finish();

  const frameSeqs = parsed.filter((m) => m.header.kind === "live.frame").map((m) => m.header.seq);
  const overlays = parsed.filter((m) => m.header.kind === "live.overlay");
  assert.deepEqual(frameSeqs, [1, 4]);
  assert.equal(overlays.length, 1);

  await core.close();
});

test("PaneOverlayCache preserves lease_id across optional-field lease overlays and tracks paused_from", async () => {
  const { PaneOverlayCache } = await import("./cache.ts");
  const cache = new PaneOverlayCache();

  // 1. Human lease established with lease_id
  cache.ingest({
    from: "m-1",
    header: { v: 1, kind: "live.overlay", sender: "m-1", pane_id: "p-1", seq: 1 },
    body: new Uint8Array(),
    jsonBody: {
      item: "lease",
      t_ms: 100,
      state: "human",
      holder: "cheng@example.com",
      lease_id: "l-human-1",
      event_id: "ev-1",
    },
  });
  let [pane] = cache.listPanes();
  assert.equal(pane.lease.state, "human");
  assert.equal(pane.lease.lease_id, "l-human-1");

  // 2. Subsequent human lease overlay omits optional lease_id -> preserved
  cache.ingest({
    from: "m-1",
    header: { v: 1, kind: "live.overlay", sender: "m-1", pane_id: "p-1", seq: 2 },
    body: new Uint8Array(),
    jsonBody: {
      item: "lease",
      t_ms: 200,
      state: "human",
      holder: "cheng@example.com",
      event_id: "ev-2",
    },
  });
  [pane] = cache.listPanes();
  assert.equal(pane.lease.lease_id, "l-human-1");

  // 3. Transition to paused without lease_id -> preserves lease_id and records paused_from: "human"
  cache.ingest({
    from: "m-1",
    header: { v: 1, kind: "live.overlay", sender: "m-1", pane_id: "p-1", seq: 3 },
    body: new Uint8Array(),
    jsonBody: {
      item: "lease",
      t_ms: 300,
      state: "paused",
      holder: "paused",
      event_id: "ev-3",
    },
  });
  [pane] = cache.listPanes();
  assert.equal(pane.lease.state, "paused");
  assert.equal(pane.lease.lease_id, "l-human-1");
  assert.equal(pane.lease.paused_from, "human");

  // 4. Hand back to agent without lease_id -> clears lease_id and paused_from
  cache.ingest({
    from: "m-1",
    header: { v: 1, kind: "live.overlay", sender: "m-1", pane_id: "p-1", seq: 4 },
    body: new Uint8Array(),
    jsonBody: {
      item: "lease",
      t_ms: 400,
      state: "agent",
      holder: "agent",
      event_id: "ev-4",
    },
  });
  [pane] = cache.listPanes();
  assert.equal(pane.lease.state, "agent");
  assert.equal(pane.lease.lease_id, undefined);
  assert.equal(pane.lease.paused_from, undefined);
});

test("PaneOverlayCache: nav_error marks the pane failed in listPanes, nav_ok clears it", async () => {
  const { PaneOverlayCache } = await import("./cache.ts");
  const cache = new PaneOverlayCache();
  const send = (jsonBody: Record<string, unknown>, seq: number) =>
    cache.ingest({ from: "m-1", header: { v: 1, kind: "live.overlay", sender: "m-1", pane_id: "p-1", seq }, body: new Uint8Array(), jsonBody });
  send({ item: "nav_error", t_ms: 5, code: "E_UNREACHABLE", message: "m-1 could not reach wiki.lan:3000 (the name does not resolve on that machine)", url: "http://wiki.lan:3000/" }, 1);
  assert.equal(cache.listPanes()[0]!.nav_error?.message, "m-1 could not reach wiki.lan:3000 (the name does not resolve on that machine)");
  send({ item: "nav_ok", t_ms: 9 }, 2);
  assert.equal(cache.listPanes()[0]!.nav_error, undefined);
});

test("an overlord-local pane streams to its own canvas like a minion pane", async () => {
  const dir = makeTempDir();
  const core = await startFakeCore(path.join(dir, "core.sock"));
  const canvasSock = path.join(dir, "canvas.sock");
  const { startCanvasServer } = await import("./index.ts");
  const srv = await startCanvasServer({ coreEndpoint: core.endpoint, socketPath: canvasSock, watchIntervalMs: 40, watchTtlMs: 15000 });
  try {
    await new Promise((r) => setTimeout(r, 40));
    const conn = await openStreamUnix(canvasSock, "/n-overlord/p-local/stream");
    assert.equal(conn.status, 200);
    await waitFor(() => core.watches.length >= 1, 2000, "live.watch to the overlord's own node");
    assert.equal(core.watches[0].to, "n-overlord");
    assert.equal(core.watches[0].body.pane_id, "p-local");
    const jpg = new Uint8Array([0xff, 0xd8, 9]);
    core.pushLive({
      from: "n-overlord",
      header: {
        v: 1, kind: "live.frame", sender: "n-overlord", pane_id: "p-local", seq: 1, t_ms: 10, profile: "full", source: "cdp",
        w: 100, h: 100, css_w: 100, css_h: 100, scale: 1, scroll_x: 0, scroll_y: 0, quality: 70, step: 0, masked: 0,
        lease: { state: "agent", holder: "agent:a" }, body_type: "image/jpeg",
      },
      body: jpg,
    });
    const received: Array<{ header: Record<string, unknown>; body: Uint8Array }> = [];
    const reader = (async () => {
      for await (const msg of parseFrameStream(conn.stream)) {
        received.push(msg);
        conn.abort();
        break;
      }
    })().catch(() => {});
    await waitFor(() => received.length >= 1, 2000, "a frame from the local pane");
    await reader;
    assert.equal(received[0].header.kind, "live.frame");
    assert.equal(received[0].header.pane_id, "p-local");
    assert.deepEqual(received[0].body, jpg);
  } finally {
    await srv.close();
    await core.close();
  }
});

// ---- D66 (v0.11.7): a stream for a pane that is gone must not hold a browser connection ----
test("D66: a stream for a pane nobody has heard of ends within 1 s with pane_closed (it does not hang)", async () => {
  const dir = makeTempDir();
  const core = await startFakeCore(path.join(dir, "core.sock"));
  const canvasSock = path.join(dir, "canvas.sock");
  const { startCanvasServer } = await import("./index.ts");
  const srv = await startCanvasServer({ coreEndpoint: core.endpoint, socketPath: canvasSock, watchIntervalMs: 40, watchTtlMs: 15000 });
  try {
    await new Promise((r) => setTimeout(r, 40));
    const started = Date.now();
    const conn = await openStreamUnix(canvasSock, "/m-1/x-gone/stream");
    assert.equal(conn.status, 200);
    const seen: Array<Record<string, unknown>> = [];
    for await (const msg of parseFrameStream(conn.stream)) seen.push(msg.header);
    const took = Date.now() - started;
    assert.ok(took < 1000, `ended in ${took} ms`);
    assert.equal(seen.length, 1);
    assert.equal(seen[0].kind, "live.overlay");
    assert.equal((seen[0].overlay as Record<string, unknown>).item, "pane_closed");
  } finally {
    await srv.close();
    await core.close();
  }
});

test("D66: a pane that said pane_closed answers 404 at once, and an open stream for it is told and ended", async () => {
  const dir = makeTempDir();
  const core = await startFakeCore(path.join(dir, "core.sock"));
  const canvasSock = path.join(dir, "canvas.sock");
  const { startCanvasServer } = await import("./index.ts");
  const srv = await startCanvasServer({ coreEndpoint: core.endpoint, socketPath: canvasSock, watchIntervalMs: 40, watchTtlMs: 15000, unknownPaneGraceMs: 60000 });
  try {
    await new Promise((r) => setTimeout(r, 40));
    const conn = await openStreamUnix(canvasSock, "/m-1/x-tab/stream");
    assert.equal(conn.status, 200);
    const seen: Array<Record<string, unknown>> = [];
    const reader = (async () => {
      for await (const msg of parseFrameStream(conn.stream)) seen.push(msg.header);
    })().catch(() => {});
    await waitFor(() => core.watches.length >= 1, 2000, "live.watch");
    core.pushLive({ from: "m-1", header: { v: 1, kind: "live.overlay", sender: "m-1", pane_id: "x-tab", seq: 1 }, body: { item: "pane_closed" } });
    await Promise.race([reader, new Promise((_, rej) => setTimeout(() => rej(new Error("stream did not end")), 2000))]);
    assert.equal((seen[0].overlay as Record<string, unknown>).item, "pane_closed");

    const started = Date.now();
    const again = await httpGetUnix(canvasSock, "/m-1/x-tab/stream");
    assert.equal(again.status, 404);
    assert.ok(Date.now() - started < 500);
    assert.match(again.body.toString(), /E_PANE_CLOSED/);
  } finally {
    await srv.close();
    await core.close();
  }
});
