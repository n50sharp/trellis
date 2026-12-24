// Minimal RFC 6455 server side for the browser extension session (docs/spec/01-prd.md). No dependency:
// the node only needs text frames (JSON), ping/pong and close. Client frames are masked, server frames are not.
import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
/** Largest message accepted from the extension (a 1280x800 JPEG frame in base64 is well under this). */
export const MAX_WS_MESSAGE = 8 * 1024 * 1024;
/** After our close frame the peer has this long to read it; then the socket is destroyed. */
const CLOSE_LINGER_MS = 200;

export interface WsConn {
  send(text: string): boolean;
  close(code?: number, reason?: string): void;
  readonly closed: boolean;
  onMessage(fn: (text: string) => void): void;
  onClose(fn: () => void): void;
}

/** A connection on a real socket, with what a liveness check needs. */
export interface LiveWsConn extends WsConn {
  ping(): void;
  /** Called whenever bytes arrive from the peer: a pong, any other frame, or part of a long one. */
  onActivity(fn: () => void): void;
}

/** Completes the upgrade handshake, answering with the chosen subprotocol; returns the connection. */
export function acceptWebSocket(req: IncomingMessage, socket: Duplex, protocol: string): LiveWsConn | null {
  const key = req.headers["sec-websocket-key"];
  if (typeof key !== "string" || req.headers.upgrade?.toLowerCase() !== "websocket") {
    socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
    return null;
  }
  const accept = createHash("sha1").update(key + GUID).digest("base64");
  socket.write(
    `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${protocol}\r\n\r\n`,
  );
  let closed = false;
  let msgFn: (t: string) => void = () => {};
  let activityFn: () => void = () => {};
  const closeFns: Array<() => void> = [];
  let buf: Buffer = Buffer.alloc(0);
  let frag: Buffer[] = [];
  let fragLen = 0;

  const frame = (op: number, payload: Buffer): Buffer => {
    const n = payload.length;
    const head = n < 126 ? Buffer.from([0x80 | op, n]) : n < 65536 ? Buffer.from([0x80 | op, 126, n >> 8, n & 255]) : Buffer.concat([Buffer.from([0x80 | op, 127]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    return Buffer.concat([head, payload]);
  };
  const markClosed = (): void => {
    if (closed) return;
    closed = true;
    for (const f of closeFns) f();
  };
  const finish = (): void => {
    socket.destroy();
    markClosed();
  };
  const sendClose = (code: number, reason = ""): void => {
    if (closed) return;
    const p = Buffer.concat([Buffer.from([code >> 8, code & 255]), Buffer.from(reason.slice(0, 100))]);
    // end() flushes what is still queued, this frame last; destroy() here would drop it and the peer would see 1006.
    socket.end(frame(8, p));
    const linger = setTimeout(() => socket.destroy(), CLOSE_LINGER_MS);
    linger.unref();
    socket.once("close", () => clearTimeout(linger));
    markClosed();
  };

  const parse = (): void => {
    for (;;) {
      if (closed || buf.length < 2) return;
      const b0 = buf[0]!;
      const b1 = buf[1]!;
      const fin = (b0 & 0x80) !== 0;
      const op = b0 & 0x0f;
      const masked = (b1 & 0x80) !== 0;
      let len = b1 & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(MAX_WS_MESSAGE)) return sendClose(1009, "too big");
        len = Number(big);
        off = 10;
      }
      if (!masked) return sendClose(1002, "client frames must be masked");
      if (len > MAX_WS_MESSAGE) return sendClose(1009, "too big");
      if (buf.length < off + 4 + len) return;
      const mask = buf.subarray(off, off + 4);
      const data = Buffer.from(buf.subarray(off + 4, off + 4 + len));
      for (let i = 0; i < data.length; i++) data[i] = data[i]! ^ mask[i & 3]!;
      buf = buf.subarray(off + 4 + len);
      if (op === 8) return sendClose(1000);
      if (op === 9) {
        if (!closed) socket.write(frame(10, data));
        continue;
      }
      if (op === 10) continue;
      if (op === 1 || op === 2 || op === 0) {
        if (op !== 0) {
          frag = [];
          fragLen = 0;
        }
        frag.push(data);
        fragLen += data.length;
        if (fragLen > MAX_WS_MESSAGE) return sendClose(1009, "too big");
        if (fin) {
          const text = Buffer.concat(frag).toString("utf8");
          frag = [];
          fragLen = 0;
          try {
            msgFn(text);
          } catch {
            // a handler error never kills the session
          }
        }
        continue;
      }
      return sendClose(1002, "bad opcode");
    }
  };

  socket.on("data", (d: Buffer) => {
    // still read after our close frame (unread input makes the close a reset, which loses the frame), but drop it
    if (closed) return;
    activityFn();
    buf = buf.length ? Buffer.concat([buf, d]) : d;
    parse();
  });
  // http sockets are half-open: a peer that goes away without a close frame only gives "end". After our own close
  // frame the linger timer owns the socket, so a late FIN must not cut the flush short.
  socket.on("end", () => {
    if (!closed) finish();
  });
  socket.on("close", finish);
  socket.on("error", finish);

  return {
    send(text) {
      if (closed) return false;
      try {
        socket.write(frame(1, Buffer.from(text, "utf8")));
        return true;
      } catch {
        return false;
      }
    },
    close: (code = 1000, reason = "") => sendClose(code, reason),
    ping() {
      if (!closed) socket.write(frame(9, Buffer.alloc(0)));
    },
    onActivity: (fn) => {
      activityFn = fn;
    },
    get closed() {
      return closed;
    },
    onMessage: (fn) => {
      msgFn = fn;
    },
    onClose: (fn) => {
      closeFns.push(fn);
    },
  };
}
