// The voice route of one node (/mission/api/voice). Real http server, real WebSocket handshake (the global
// client), FakeVoiceEngine for listening (the node no longer speaks). No model, no network beyond loopback.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import type { VoiceEngine } from "./engine.ts";
import { FakeVoiceEngine } from "./fake_engine.ts";
import { pcmToBase64, VOICE_SUBPROTOCOL } from "./protocol.ts";
import { createVoiceServer, type VoiceServer, type VoiceServerOptions } from "./server.ts";

const cleanups: Array<() => Promise<void> | void> = [];
after(async () => {
  for (const c of cleanups.reverse()) await c();
});

type Frame = Record<string, any>;

class Client {
  readonly frames: Frame[] = [];
  closed = false;
  closeCode: number | null = null;
  private readonly waiters: Array<() => void> = [];
  readonly ws: WebSocket;
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (e) => {
      this.frames.push(JSON.parse(String(e.data)));
      this.poke();
    };
    ws.onclose = (e) => {
      this.closeCode = e.code;
      this.closed = true;
      this.poke();
    };
  }
  private poke(): void {
    for (const w of this.waiters.splice(0)) w();
  }
  static open(url: string, protocols: string[] = [VOICE_SUBPROTOCOL]): Promise<Client> {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url, protocols);
      const c = new Client(ws);
      ws.onopen = () => resolve(c);
      ws.onerror = () => reject(new Error("socket refused"));
      cleanups.push(() => ws.close());
    });
  }
  send(o: unknown): void {
    this.ws.send(typeof o === "string" ? o : JSON.stringify(o));
  }
  async until<T>(find: () => T | undefined, ms = 3000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
      const v = find();
      if (v !== undefined) return v;
      if (Date.now() > end) throw new Error(`timed out; frames so far: ${JSON.stringify(this.frames)}`);
      await new Promise<void>((r) => {
        this.waiters.push(r);
        setTimeout(r, 25);
      });
    }
  }
  frame(t: string, id?: string): Promise<Frame> {
    return this.until(() => this.frames.find((f) => f.t === t && (id === undefined || f.id === id)));
  }
  waitClosed(): Promise<void> {
    return this.until(() => (this.closed ? true : undefined)).then(() => undefined);
  }
}

interface Rig {
  base: string;
  voice: VoiceServer;
  engine: VoiceEngine;
  created: () => number;
  closedEngines: () => number;
  dir: string;
  /** The next upgraded socket is corked before the voice server sees it, so nothing it writes is flushed yet. */
  corkNext: () => void;
}

const NOPE = { engine: false, stt: false, tts: false, web: false, available: false, missing: ["x"] };
const FULL = { engine: true, stt: true, tts: false, web: true, available: true, missing: [] };

/** A node page server: the front door adds trellis-login when the URL has ?login=1 (the overlord's way). */
async function boot(
  o: {
    engine?: VoiceEngine;
    pack?: typeof FULL;
    overlord?: boolean;
    idleMs?: number;
    pingMs?: number;
    maxMissedPongs?: number;
    machine?: string;
    createEngine?: VoiceServerOptions["createEngine"];
    onError?: VoiceServerOptions["onError"];
  } = {},
): Promise<Rig> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-server-"));
  const web = path.join(dir, "web", "vad-web-0.0.31", "dist");
  fs.mkdirSync(web, { recursive: true });
  fs.writeFileSync(path.join(web, "bundle.min.js"), "export const vad = 1;\n");
  fs.writeFileSync(path.join(web, "bundle.min.js.LICENSE.txt"), "licence\n");
  fs.writeFileSync(path.join(web, "silero_vad_v5.onnx"), Buffer.from([1, 2, 3, 4]));
  const ort = path.join(dir, "web", "onnxruntime-web-1.22.0", "dist");
  fs.mkdirSync(ort, { recursive: true });
  fs.writeFileSync(path.join(ort, "ort-wasm-simd-threaded.wasm"), Buffer.from([0, 0x61, 0x73, 0x6d]));
  fs.writeFileSync(path.join(ort, "ort-wasm-simd-threaded.mjs"), "export default 1;\n");
  fs.writeFileSync(path.join(dir, "secret.txt"), "never served\n");
  const engine = o.engine ?? new FakeVoiceEngine({ texts: { 1600: "hello there" } });
  let created = 0;
  let closedEngines = 0;
  let cork = false;
  // pingMs / maxMissedPongs are spread in as extra keys of the options object.
  const ping = {
    ...(o.pingMs !== undefined ? { pingMs: o.pingMs } : {}),
    ...(o.maxMissedPongs !== undefined ? { maxMissedPongs: o.maxMissedPongs } : {}),
  };
  const opts: VoiceServerOptions = {
    ...ping,
    dir,
    machine: o.machine ?? "box-1",
    packStatus: () => o.pack ?? FULL,
    createEngine:
      o.createEngine ??
      (async () => {
        created++;
        return {
          stt: (p) => engine.stt(p),
          close: async () => {
            closedEngines++;
          },
        };
      }),
    ...(o.idleMs !== undefined ? { idleMs: o.idleMs } : {}),
    ...(o.onError ? { onError: o.onError } : {}),
    ...(o.overlord ? { authorize: (req) => typeof req.headers["trellis-login"] === "string" } : {}),
  };
  const voice = createVoiceServer(opts);
  const front = (req: http.IncomingMessage): void => {
    if (new URL(req.url ?? "/", "http://x").searchParams.get("login")) req.headers["trellis-login"] = "owner";
  };
  const server = http.createServer((req, res) => {
    front(req);
    voice.http(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end("nope");
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    front(req);
    if (cork) {
      cork = false;
      socket.cork();
    }
    if (!voice.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(async () => {
    await voice.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { base: `127.0.0.1:${(server.address() as AddressInfo).port}`, voice, engine, created: () => created, closedEngines: () => closedEngines, dir, corkNext: () => { cork = true; } };
}

async function connect(r: Rig, query = ""): Promise<Client> {
  return Client.open(`ws://${r.base}/mission/api/voice${query}`);
}

function pcmB64(samples: number): string {
  return pcmToBase64(new Int16Array(samples).fill(100));
}

function raw(r: Rig, p: string): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    http
      .get({ host: "127.0.0.1", port: Number(r.base.split(":")[1]), path: p }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }));
      })
      .on("error", reject);
  });
}

test("hello answers ready with what this node can do", async () => {
  const r = await boot();
  const c = await connect(r);
  assert.equal(r.created(), 0, "the engine waits for the first hello");
  c.send({ t: "hello", lang: "auto" });
  const ready = await c.frame("ready");
  assert.deepEqual(ready, { t: "ready", stt: true, tts: false, langs: ["en", "zh"] });
  assert.equal(r.created(), 1);
});

test("utt gives the heard text with its language and time", async () => {
  const r = await boot();
  const c = await connect(r);
  c.send({ t: "hello", lang: "en" });
  await c.frame("ready");
  c.send({ t: "utt", id: "u1", rate: 16000, pcm16: pcmB64(1600) });
  const text = await c.frame("text", "u1");
  assert.equal(text.text, "hello there");
  assert.equal(text.lang, "en");
  assert.equal(typeof text.ms, "number");
  assert.deepEqual((r.engine as FakeVoiceEngine).sttCalls, [1600]);
});

test("a 31 second utterance is E_TOO_LONG; 30 seconds is fine", async () => {
  const r = await boot();
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  c.send({ t: "utt", id: "big", rate: 16000, pcm16: pcmB64(16000 * 31) });
  const e = await c.frame("error", "big");
  assert.equal(e.code, "E_TOO_LONG");
  assert.equal(typeof e.message, "string");
  assert.equal(e.message.includes("\n"), false);
  c.send({ t: "utt", id: "ok", rate: 16000, pcm16: pcmB64(16000 * 30) });
  await c.frame("text", "ok");
  assert.deepEqual((r.engine as FakeVoiceEngine).sttCalls, [480000]);
});

test("bad JSON, unknown frames and sending before hello are E_BAD_FRAME; the socket stays open", async () => {
  const r = await boot();
  const c = await connect(r);
  c.send("this is not json");
  assert.equal((await c.frame("error")).code, "E_BAD_FRAME");
  c.send({ t: "dance" });
  c.send({ t: "utt", id: "early", rate: 16000, pcm16: pcmB64(160) });
  await c.until(() => (c.frames.filter((f) => f.code === "E_BAD_FRAME").length === 3 ? true : undefined));
  c.send({ t: "hello", lang: "en" });
  await c.frame("ready");
  c.send({ t: "utt", id: "wrong-rate", rate: 8000, pcm16: pcmB64(160) });
  c.send({ t: "utt", id: "bad-b64", rate: 16000, pcm16: "!!!!" });
  c.send({ t: "utt", id: "odd", rate: 16000, pcm16: Buffer.from([1, 2, 3]).toString("base64") });
  await c.until(() => (c.frames.filter((f) => f.code === "E_BAD_FRAME").length === 6 ? true : undefined));
  assert.equal(c.closed, false);
});

test("a third open connection gets E_BUSY and is closed; a freed slot works again", async () => {
  const r = await boot();
  const a = await connect(r);
  const b = await connect(r);
  a.send({ t: "hello", lang: "auto" });
  b.send({ t: "hello", lang: "auto" });
  await a.frame("ready");
  await b.frame("ready");
  r.corkNext();
  const c = await connect(r);
  assert.equal((await c.frame("error")).code, "E_BUSY");
  await c.waitClosed();
  assert.equal(c.closeCode, 1013);
  a.send({ t: "bye" });
  await a.waitClosed();
  const d = await connect(r);
  d.send({ t: "hello", lang: "auto" });
  await d.frame("ready");
});

test("the overlord refuses a connection without the owner's login, but serves the owner", async () => {
  const r = await boot({ overlord: true });
  const anon = await connect(r);
  const e = await anon.frame("error");
  assert.equal(e.code, "E_UNAUTHENTICATED");
  await anon.waitClosed();
  assert.equal(r.created(), 0);
  assert.equal((await raw(r, "/mission/api/voice/status")).status, 401);
  assert.equal((await raw(r, "/mission/api/voice/assets/bundle.min.js")).status, 401);
  const owner = await connect(r, "?login=1");
  owner.send({ t: "hello", lang: "auto" });
  await owner.frame("ready");
  assert.equal((await raw(r, "/mission/api/voice/status?login=1")).status, 200);
});

test("without the pack the status says why and the socket answers E_VOICE_OFF and closes", async () => {
  const r = await boot({ pack: NOPE as never, machine: "ryzen-9" });
  const st = await raw(r, "/mission/api/voice/status");
  assert.equal(st.status, 200);
  assert.deepEqual(JSON.parse(st.body.toString()), {
    available: false,
    stt: false,
    tts: false,
    langs: ["en", "zh"],
    reason: "voice pack not installed on ryzen-9",
  });
  const c = await connect(r);
  const e = await c.frame("error");
  assert.equal(e.code, "E_VOICE_OFF");
  await c.waitClosed();
  assert.equal(r.created(), 0);
});

test("status with the pack in place", async () => {
  const r = await boot();
  const st = JSON.parse((await raw(r, "/mission/api/voice/status")).body.toString());
  assert.deepEqual(st, { available: true, stt: true, tts: false, langs: ["en", "zh"] });
});

test("a socket that does not offer trellis-voice.v1 is refused", async () => {
  const r = await boot();
  await assert.rejects(Client.open(`ws://${r.base}/mission/api/voice`, ["something-else"]));
});

test("assets: only the browser files of the pack are served, with cache headers and the right types", async () => {
  const r = await boot();
  const js = await raw(r, "/mission/api/voice/assets/bundle.min.js");
  assert.equal(js.status, 200);
  assert.equal(js.body.toString(), "export const vad = 1;\n");
  assert.match(String(js.headers["content-type"]), /^text\/javascript/);
  assert.equal(js.headers["cache-control"], "max-age=86400");
  assert.ok(js.headers.etag);
  const wasm = await raw(r, "/mission/api/voice/assets/ort-wasm-simd-threaded.wasm");
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers["content-type"], "application/wasm");
  assert.deepEqual([...wasm.body], [0, 0x61, 0x73, 0x6d]);
  assert.match(String((await raw(r, "/mission/api/voice/assets/ort-wasm-simd-threaded.mjs")).headers["content-type"]), /^text\/javascript/);
  assert.equal((await raw(r, "/mission/api/voice/assets/silero_vad_v5.onnx")).status, 200);
  // a repeat visit with the tag gets 304
  const again = await new Promise<number>((resolve) => {
    http.get({ host: "127.0.0.1", port: Number(r.base.split(":")[1]), path: "/mission/api/voice/assets/bundle.min.js", headers: { "if-none-match": String(js.headers.etag) } }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
  });
  assert.equal(again, 304);
  for (const bad of [
    "/mission/api/voice/assets/secret.txt",
    "/mission/api/voice/assets/bundle.min.js.LICENSE.txt",
    "/mission/api/voice/assets/sherpa-onnx-asr.js",
    "/mission/api/voice/assets/../secret.txt",
    "/mission/api/voice/assets/..%2fsecret.txt",
    "/mission/api/voice/assets/web/vad-web-0.0.31/dist/bundle.min.js",
    "/mission/api/voice/assets/%2e%2e/%2e%2e/etc/passwd",
    "/mission/api/voice/assets/",
    "/mission/api/voice/assets/nothing.js",
  ]) {
    assert.equal((await raw(r, bad)).status, 404, bad);
  }
});

test("one engine is shared and is closed 10 minutes (here: a moment) after the last connection", async () => {
  const r = await boot({ idleMs: 80 });
  const a = await connect(r);
  const b = await connect(r);
  a.send({ t: "hello", lang: "auto" });
  b.send({ t: "hello", lang: "auto" });
  await a.frame("ready");
  await b.frame("ready");
  assert.equal(r.created(), 1);
  a.send({ t: "bye" });
  await a.waitClosed();
  await new Promise((x) => setTimeout(x, 200));
  assert.equal(r.closedEngines(), 0, "still one connection open");
  b.send({ t: "bye" });
  await b.waitClosed();
  await new Promise((x) => setTimeout(x, 250));
  assert.equal(r.closedEngines(), 1);
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  assert.equal(r.created(), 2, "a new engine starts after the idle close");
});

test("speech to text runs one at a time on the node", async () => {
  let running = 0;
  let peak = 0;
  const engine: VoiceEngine = {
    async stt() {
      running++;
      peak = Math.max(peak, running);
      await new Promise((x) => setTimeout(x, 30));
      running--;
      return { text: "t", lang: "en", ms: 30 };
    },
    async close() {},
  };
  const r = await boot({ engine });
  const a = await connect(r);
  const b = await connect(r);
  for (const c of [a, b]) {
    c.send({ t: "hello", lang: "auto" });
    await c.frame("ready");
  }
  a.send({ t: "utt", id: "a1", rate: 16000, pcm16: pcmB64(160) });
  b.send({ t: "utt", id: "b1", rate: 16000, pcm16: pcmB64(160) });
  a.send({ t: "utt", id: "a2", rate: 16000, pcm16: pcmB64(160) });
  await a.frame("text", "a2");
  await b.frame("text", "b1");
  assert.equal(peak, 1);
});

test("engine failures reach the page as one plain line, never the engine's own text", async () => {
  const engine: VoiceEngine = {
    async stt() {
      throw new Error("onnx runtime exploded at /var/lib/secret/model.onnx");
    },
    async close() {},
  };
  const r = await boot({ engine });
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  c.send({ t: "utt", id: "u", rate: 16000, pcm16: pcmB64(160) });
  const e = await c.frame("error", "u");
  assert.equal(e.code, "E_ENGINE");
  assert.doesNotMatch(e.message, /onnx|secret|\/var/i);
});

test("V13H VT2: a makeEngine that never resolves gives E_ENGINE at 30 s and logs the step", async (t) => {
  let calls = 0;
  let markStarted!: () => void;
  const engineStarted = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  let resolveDangling: ((e: VoiceEngine) => void) | null = null;
  t.after(() => {
    // Allow file-level voice.close() cleanup to settle even when product timeout is not yet implemented.
    resolveDangling?.({
      async stt() {
        return { text: "", lang: "en", ms: 0 };
      },
      async close() {},
    });
  });
  const errors: unknown[] = [];
  const r = await boot({
    pack: FULL,
    createEngine: () => {
      calls++;
      markStarted();
      return new Promise<VoiceEngine>((resolve) => {
        resolveDangling = resolve;
      });
    },
    onError: (err) => errors.push(err),
  });

  const c = await connect(r);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  try {
    c.send({ t: "hello", lang: "auto" });
    await engineStarted;
    assert.equal(calls, 1);

    t.mock.timers.tick(29_999);
    await Promise.resolve();
    await Promise.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(c.frames.length, 0);

    t.mock.timers.tick(1);
  } finally {
    t.mock.timers.reset();
  }

  const e = await c.frame("error");
  assert.equal(e.code, "E_ENGINE");
  assert.ok(errors.length >= 1, "expected onError to be called on engine start timeout");
  const msg = String((errors[0] as Error)?.message ?? errors[0]);
  assert.match(msg, /voice engine start/i);
  assert.match(msg, /timed out/i);
});

interface RawClient {
  socket: net.Socket;
  frames: Frame[];
  pings: () => number;
  closeCode: () => number | null;
  ended: () => boolean;
  send(o: unknown): void;
}

async function poll(what: string, fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
    await new Promise((x) => setTimeout(x, 10));
  }
}

function maskedFrame(op: number, payload: Buffer): Buffer {
  assert.ok(payload.length < 126);
  const mask = Buffer.from([1, 2, 3, 4]);
  const data = Buffer.from(payload.map((b, i) => b ^ mask[i & 3]!));
  return Buffer.concat([Buffer.from([0x80 | op, 0x80 | payload.length]), mask, data]);
}

/** A voice client on a raw socket (the global client cannot half-close or ignore pings). Says hello and waits for ready. */
async function rawVoice(t: TestContext, r: Rig, o: { pong?: boolean } = {}): Promise<RawClient> {
  const socket = net.connect(Number(r.base.split(":")[1]), "127.0.0.1");
  t.after(() => {
    socket.destroy();
  });
  const frames: Frame[] = [];
  let pings = 0;
  let closeCode: number | null = null;
  let ended = false;
  let upgraded = false;
  let buf = Buffer.alloc(0);
  for (const ev of ["end", "close", "error"]) {
    socket.on(ev, () => {
      ended = true;
    });
  }
  const send = (obj: unknown): void => {
    socket.write(maskedFrame(1, Buffer.from(JSON.stringify(obj))));
  };
  socket.on("data", (d: Buffer) => {
    buf = Buffer.concat([buf, d]);
    if (!upgraded) {
      const i = buf.indexOf("\r\n\r\n");
      if (i < 0) return;
      upgraded = true;
      buf = buf.subarray(i + 4);
    }
    while (buf.length >= 2) {
      let len = buf[1]! & 0x7f;
      let off = 2;
      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      }
      if (buf.length < off + len) return;
      const op = buf[0]! & 0x0f;
      const payload = Buffer.from(buf.subarray(off, off + len));
      buf = buf.subarray(off + len);
      if (op === 1) frames.push(JSON.parse(payload.toString()));
      if (op === 8 && closeCode === null) closeCode = payload.length >= 2 ? payload.readUInt16BE(0) : 1005;
      if (op === 9) {
        pings++;
        if (o.pong && socket.writable) socket.write(maskedFrame(10, payload));
      }
    }
  });
  socket.write(`GET /mission/api/voice HTTP/1.1\r\nHost: ${r.base}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: ${VOICE_SUBPROTOCOL}\r\n\r\n`);
  await poll("101", () => upgraded || ended);
  send({ t: "hello", lang: "auto" });
  await poll("ready on a raw client", () => frames.some((f) => f.t === "ready"));
  return { socket, frames, pings: () => pings, closeCode: () => closeCode, ended: () => ended, send };
}

/** Both slots are taken by raw clients, both vanish with a bare FIN; a new client must get ready within a second. */
async function finFreesSlots(t: TestContext, r: Rig): Promise<void> {
  const a = await rawVoice(t, r);
  const b = await rawVoice(t, r);
  a.socket.end();
  b.socket.end();
  const deadline = Date.now() + 1000;
  for (;;) {
    const c = await connect(r);
    c.send({ t: "hello", lang: "auto" });
    const f = await c.until(() => c.frames.find((x) => x.t === "ready" || x.t === "error"));
    if (f.t === "ready") return;
    assert.equal(f.code, "E_BUSY");
    c.ws.close();
    assert.ok(Date.now() < deadline, "slots were still held 1 s after both clients sent FIN");
    await new Promise((x) => setTimeout(x, 50));
  }
}

test("two clients that end without a close frame give their slots back (pings on)", async (t) => {
  await finFreesSlots(t, await boot({ pingMs: 50, maxMissedPongs: 2 }));
});

test("two clients that end without a close frame give their slots back by the FIN alone (default 20 s ping)", async (t) => {
  await finFreesSlots(t, await boot());
});

test("a client that ignores pings is closed with 1001 and its slot is freed", async (t) => {
  const r = await boot({ pingMs: 150, maxMissedPongs: 2 });
  await rawVoice(t, r, { pong: true });
  const idle = await rawVoice(t, r);
  await poll("close frame for the idle client", () => idle.closeCode() !== null, 4000);
  assert.equal(idle.closeCode(), 1001);
  assert.ok(idle.pings() >= 2, `pinged ${idle.pings()} times before the close`);
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  const f = await c.until(() => c.frames.find((x) => x.t === "ready" || x.t === "error"));
  assert.equal(f.t, "ready");
});

test("when the last connection is closed for not answering pings, the engine idle timer starts", async (t) => {
  const r = await boot({ pingMs: 100, maxMissedPongs: 2, idleMs: 80 });
  const idle = await rawVoice(t, r);
  assert.equal(r.closedEngines(), 0);
  await poll("close frame for the idle client", () => idle.closeCode() !== null, 4000);
  assert.equal(idle.closeCode(), 1001);
  await poll("engine closed after idleMs", () => r.closedEngines() === 1);
});

test("a client that answers pings and a client that keeps sending frames are both left open", async (t) => {
  const r = await boot({ pingMs: 150, maxMissedPongs: 2 });
  const ponger = await rawVoice(t, r, { pong: true });
  const talker = await rawVoice(t, r);
  const timer = setInterval(() => {
    if (talker.socket.writable) talker.send({ t: "hello", lang: "auto" });
  }, 30);
  try {
    await poll("ten ping periods", () => ponger.pings() >= 10 || ponger.ended() || talker.ended(), 10_000);
    assert.deepEqual(
      { ponger: ponger.closeCode(), talker: talker.closeCode(), pongerEnded: ponger.ended(), talkerEnded: talker.ended() },
      { ponger: null, talker: null, pongerEnded: false, talkerEnded: false },
    );
  } finally {
    clearInterval(timer);
  }
});
