// ws.ts against a real node:http server and raw node:net clients: a client FIN without a close frame ends the
// connection, close frames are flushed before the socket goes away, ping/pong and onActivity work.
import assert from "node:assert/strict";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import { test, type TestContext } from "node:test";

import { acceptWebSocket, type LiveWsConn, type WsConn } from "./ws.ts";

interface Frame {
  op: number;
  payload: Buffer;
}

interface Peer {
  socket: net.Socket;
  frames: Frame[];
  ended: () => boolean;
  send(op: number, payload?: Buffer): void;
}

async function until(what: string, fn: () => boolean, ms = 1000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function masked(op: number, payload: Buffer): Buffer {
  const mask = Buffer.from([1, 2, 3, 4]);
  const data = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]!));
  return Buffer.concat([Buffer.from([0x80 | op, 0x80 | payload.length]), mask, data]);
}

async function open(t: TestContext, opts: { allowHalfOpen?: boolean } = {}) {
  let conn: LiveWsConn | null = null;
  let raw: Duplex | null = null;
  let closes = 0;
  const server = http.createServer();
  server.on("upgrade", (req, socket) => {
    raw = socket;
    conn = acceptWebSocket(req, socket, "test") as LiveWsConn | null;
    conn?.onClose(() => {
      closes++;
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const socket = net.connect({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", allowHalfOpen: opts.allowHalfOpen ?? false });
  t.after(() => {
    socket.destroy();
    raw?.destroy();
    server.closeAllConnections();
    server.close();
  });
  const frames: Frame[] = [];
  let buf = Buffer.alloc(0);
  let upgraded = false;
  let ended = false;
  socket.on("error", () => {
    ended = true;
  });
  socket.on("end", () => {
    ended = true;
  });
  socket.on("close", () => {
    ended = true;
  });
  socket.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    if (!upgraded) {
      const i = buf.indexOf("\r\n\r\n");
      if (i < 0) return;
      upgraded = true;
      buf = buf.subarray(i + 4);
    }
    while (buf.length >= 2) {
      const len = buf[1]! & 0x7f;
      assert.ok(len < 126, "test frames are short");
      if (buf.length < 2 + len) return;
      frames.push({ op: buf[0]! & 0x0f, payload: Buffer.from(buf.subarray(2, 2 + len)) });
      buf = buf.subarray(2 + len);
    }
  });
  socket.write("GET / HTTP/1.1\r\nHost: x\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: test\r\n\r\n");
  await until("101", () => upgraded && conn !== null, 3000);
  const peer: Peer = {
    socket,
    frames,
    ended: () => ended,
    send: (op, payload = Buffer.alloc(0)) => {
      socket.write(masked(op, payload));
    },
  };
  return { ws: conn as unknown as LiveWsConn, raw: raw as unknown as Duplex, peer, closes: () => closes };
}

test("a client FIN without a close frame fires onClose once and marks the connection closed", async (t) => {
  const { ws, peer, closes } = await open(t);
  peer.socket.end();
  await until("onClose after FIN", () => closes() > 0);
  assert.equal(ws.closed, true);
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(closes(), 1);
});

test("a client close frame is answered with close 1000, fires onClose once and ends the socket", async (t) => {
  const { peer, closes } = await open(t);
  peer.send(8, Buffer.from([0x03, 0xe8]));
  await until("close frame", () => peer.frames.some((f) => f.op === 8));
  assert.equal(peer.frames.find((f) => f.op === 8)!.payload.readUInt16BE(0), 1000);
  await until("socket end", () => peer.ended());
  await new Promise((r) => setTimeout(r, 100));
  assert.equal(closes(), 1);
});

test("a client ping is answered with a pong carrying the same payload", async (t) => {
  const { peer } = await open(t);
  peer.send(9, Buffer.from("are you there"));
  await until("pong", () => peer.frames.some((f) => f.op === 10));
  assert.equal(peer.frames.find((f) => f.op === 10)!.payload.toString(), "are you there");
});

test("ws.ping() sends an empty ping frame and the client's pong triggers onActivity", async (t) => {
  const { ws, peer } = await open(t);
  let activity = 0;
  ws.onActivity(() => {
    activity++;
  });
  ws.ping();
  await until("ping", () => peer.frames.some((f) => f.op === 9));
  assert.equal(peer.frames.find((f) => f.op === 9)!.payload.length, 0);
  assert.equal(activity, 0);
  peer.send(10);
  await until("onActivity", () => activity > 0);
});

test("close() flushes frames that were still unwritten, then the close frame", async (t) => {
  const { ws, raw, peer, closes } = await open(t);
  raw.cork();
  ws.send(JSON.stringify({ t: "error", code: "E_BUSY" }));
  ws.close(1013, "E_BUSY");
  assert.equal(closes(), 1, "onClose runs synchronously");
  assert.equal(ws.closed, true);
  await until("socket end", () => peer.ended());
  assert.deepEqual(
    peer.frames.map((f) => f.op),
    [1, 8],
  );
  assert.deepEqual(JSON.parse(peer.frames[0]!.payload.toString()), { t: "error", code: "E_BUSY" });
  assert.equal(peer.frames[1]!.payload.readUInt16BE(0), 1013);
  assert.equal(peer.frames[1]!.payload.subarray(2).toString(), "E_BUSY");
});

test("after close() the socket is destroyed even when the peer never answers or ends", async (t) => {
  const { ws, raw, peer } = await open(t, { allowHalfOpen: true });
  ws.close(1000);
  await until("server socket destroyed", () => raw.destroyed);
  assert.equal(peer.socket.writableEnded, false, "the peer never ended its side");
});
