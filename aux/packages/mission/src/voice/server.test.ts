// R77 (v0.11.2): the voice route of one node (/mission/api/voice). Real http server, real WebSocket handshake (the global
// client), FakeVoiceEngine for speech. No model, no network beyond loopback.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import type { SttResult, TtsOptions, TtsResult, VoiceEngine } from "./engine.ts";
import { FakeVoiceEngine } from "./fake_engine.ts";
import { pcmFromBase64, pcmToBase64, VOICE_SUBPROTOCOL } from "./protocol.ts";
import { createVoiceServer, type VoiceServer, type VoiceServerOptions } from "./server.ts";

const cleanups: Array<() => Promise<void> | void> = [];
after(async () => {
  for (const c of cleanups.reverse()) await c();
});

type Frame = Record<string, any>;

class Client {
  readonly frames: Frame[] = [];
  closed = false;
  private readonly waiters: Array<() => void> = [];
  readonly ws: WebSocket;
  private constructor(ws: WebSocket) {
    this.ws = ws;
    ws.onmessage = (e) => {
      this.frames.push(JSON.parse(String(e.data)));
      this.poke();
    };
    ws.onclose = () => {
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
  pcm(id: string): Frame[] {
    return this.frames.filter((f) => f.t === "pcm" && f.id === id);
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
}

const NOPE = { engine: false, stt: false, tts: false, web: false, available: false, missing: ["x"] };
const FULL = { engine: true, stt: true, tts: true, web: true, available: true, missing: [] };

/** A node page server: the front door adds trellis-login when the URL has ?login=1 (the overlord's way). */
async function boot(
  o: { engine?: VoiceEngine; pack?: typeof FULL; overlord?: boolean; idleMs?: number; machine?: string } = {},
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
  const opts: VoiceServerOptions = {
    dir,
    machine: o.machine ?? "box-1",
    packStatus: () => o.pack ?? FULL,
    createEngine: async () => {
      created++;
      return {
        stt: (p) => engine.stt(p),
        tts: (t, x) => engine.tts(t, x),
        close: async () => {
          closedEngines++;
        },
      };
    },
    ...(o.idleMs !== undefined ? { idleMs: o.idleMs } : {}),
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
    if (!voice.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(async () => {
    await voice.close();
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return { base: `127.0.0.1:${(server.address() as AddressInfo).port}`, voice, engine, created: () => created, closedEngines: () => closedEngines, dir };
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

/** An engine that speaks one chunk, then waits for `release()` before the rest: for interrupt tests. */
class GatedEngine implements VoiceEngine {
  readonly spoken: string[] = [];
  private gate!: () => void;
  private readonly open = new Promise<void>((r) => (this.gate = r));
  release(): void {
    this.gate();
  }
  async stt(): Promise<SttResult> {
    return { text: "x", lang: "en", ms: 1 };
  }
  async tts(text: string, o: TtsOptions): Promise<TtsResult> {
    this.spoken.push(text);
    o.onChunk(new Int16Array(240).fill(5), false);
    await this.open;
    o.onChunk(new Int16Array(240).fill(6), false);
    o.onChunk(new Int16Array(240).fill(7), true);
    return { first_audio_ms: 1, ms: 5 };
  }
  async close(): Promise<void> {}
}

test("hello answers ready with what this node can do", async () => {
  const r = await boot();
  const c = await connect(r);
  assert.equal(r.created(), 0, "the engine waits for the first hello");
  c.send({ t: "hello", lang: "auto" });
  const ready = await c.frame("ready");
  assert.deepEqual(ready, { t: "ready", stt: true, tts: true, langs: ["en", "zh"] });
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

test("say streams pcm frames in order, the last one marked, then said", async () => {
  const r = await boot();
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  c.send({ t: "say", id: "s1", text: "One. Two." });
  const said = await c.frame("said", "s1");
  assert.equal(typeof said.ms, "number");
  const frames = c.pcm("s1");
  assert.deepEqual(frames.map((f) => f.seq), [0, 1]);
  assert.deepEqual(frames.map((f) => f.last), [false, true]);
  assert.ok(frames.every((f) => f.rate === 24000));
  assert.equal(pcmFromBase64(frames[0]!.pcm16)!.length, 2400);
  const idx = c.frames.findIndex((f) => f.t === "said");
  assert.ok(c.frames.slice(0, idx).filter((f) => f.t === "pcm").length === 2, "pcm comes before said");
});

test("says are spoken in arrival order", async () => {
  const r = await boot();
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  for (const id of ["a", "b", "c"]) c.send({ t: "say", id, text: `Sentence ${id}.` });
  await c.frame("said", "c");
  assert.deepEqual(c.frames.filter((f) => f.t === "said").map((f) => f.id), ["a", "b", "c"]);
  assert.deepEqual((r.engine as FakeVoiceEngine).ttsCalls, ["Sentence a.", "Sentence b.", "Sentence c."]);
});

test("interrupt mid-say sends no more pcm for that id and drops the queued says", async () => {
  const gated = new GatedEngine();
  const r = await boot({ engine: gated });
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  c.send({ t: "say", id: "first", text: "Long one." });
  c.send({ t: "say", id: "second", text: "Never spoken." });
  await c.until(() => (c.pcm("first").length === 1 ? true : undefined));
  c.send({ t: "interrupt" });
  await new Promise((x) => setTimeout(x, 60));
  gated.release();
  await new Promise((x) => setTimeout(x, 100));
  assert.equal(c.pcm("first").length, 1, "nothing after the interrupt");
  assert.equal(c.pcm("second").length, 0);
  assert.deepEqual(gated.spoken, ["Long one."], "the queued say was dropped, not spoken");
  assert.equal(c.frames.some((f) => f.t === "said"), false);
  // the connection still works afterwards
  c.send({ t: "say", id: "third", text: "Again." });
  await c.frame("said", "third");
  assert.ok(c.pcm("third").length >= 1);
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

test("a say over 400 characters is E_TOO_LONG", async () => {
  const r = await boot();
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  c.send({ t: "say", id: "long", text: "a".repeat(401) });
  assert.equal((await c.frame("error", "long")).code, "E_TOO_LONG");
  c.send({ t: "say", id: "edge", text: "a".repeat(400) });
  await c.frame("said", "edge");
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
  const c = await connect(r);
  assert.equal((await c.frame("error")).code, "E_BUSY");
  await c.waitClosed();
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
  assert.deepEqual(st, { available: true, stt: true, tts: true, langs: ["en", "zh"] });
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
    async tts() {
      return { first_audio_ms: 0, ms: 0 };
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
    async tts() {
      throw new Error("kokoro: bad lexicon at /var/lib/x");
    },
    async close() {},
  };
  const r = await boot({ engine });
  const c = await connect(r);
  c.send({ t: "hello", lang: "auto" });
  await c.frame("ready");
  c.send({ t: "utt", id: "u", rate: 16000, pcm16: pcmB64(160) });
  c.send({ t: "say", id: "s", text: "Hi." });
  const e1 = await c.frame("error", "u");
  const e2 = await c.frame("error", "s");
  for (const e of [e1, e2]) {
    assert.equal(e.code, "E_ENGINE");
    assert.doesNotMatch(e.message, /onnx|kokoro|secret|\/var/i);
  }
});
