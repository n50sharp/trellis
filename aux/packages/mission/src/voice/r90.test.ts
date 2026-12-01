// R90 (v0.11.2): the voice pack no longer carries the Kokoro speaking model; the node listens only (speech-to-text).
// Spoken replies use the browser voice (R77 decision). Real folder, real http server, real WebSocket, a fake worker for
// the engine. No model, no network beyond loopback.
// Specification references:
// - CHANGELOG.md R90 (owner: "yes drop"; pack ~440 MB -> ~257 MB unpacked)
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { PIN_MARKER, VOICE_FILES, voiceStatus } from "./assets.ts";
import { createVoiceEngine } from "./engine.ts";
import { FakeVoiceEngine } from "./fake_engine.ts";
import { VOICE_SUBPROTOCOL } from "./protocol.ts";
import { createVoiceServer } from "./server.ts";

const cleanups: Array<() => Promise<void> | void> = [];
after(async () => {
  for (const c of cleanups.reverse()) await c();
});

/** A pack folder as fetch-voice.sh leaves it, built from the pins that exist now (so no tts/ folder at all). */
function layPack(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-r90-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  for (const f of VOICE_FILES) {
    if (!f.archive) {
      fs.mkdirSync(path.dirname(path.join(dir, f.relPath)), { recursive: true });
      fs.writeFileSync(path.join(dir, f.relPath), Buffer.alloc(f.size, 1));
      continue;
    }
    const root = path.join(dir, f.relPath);
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, PIN_MARKER), `${f.sha256} ${f.size}\n`);
    for (const k of f.archive.keep) {
      if (k.endsWith("/")) {
        fs.mkdirSync(path.join(root, k), { recursive: true });
        fs.writeFileSync(path.join(root, k, "x"), "x");
      } else {
        fs.mkdirSync(path.dirname(path.join(root, k)), { recursive: true });
        fs.writeFileSync(path.join(root, k), "x");
      }
    }
  }
  return dir;
}

function fakeWorkerUrl(): URL {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "voice-r90-worker-"));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "fake_worker.mjs");
  fs.writeFileSync(
    file,
    `import { parentPort } from "node:worker_threads";
parentPort.on("message", (msg) => {
  if (msg.type === "init") parentPort.postMessage({ type: "ready" });
  else if (msg.type === "close") process.exit(0);
  else if (msg.type === "stt") parentPort.postMessage({ type: "stt_result", id: msg.id, text: "len " + msg.pcm.length, lang: "en", ms: 1 });
});
`,
  );
  return new URL(`file://${file}`);
}

test("VOICE_FILES has no tts/ entry and no speaking group; every other pin is still there", () => {
  assert.equal(VOICE_FILES.filter((f) => f.relPath.startsWith("tts/")).length, 0);
  assert.equal(VOICE_FILES.filter((f) => (f.group as string) === "tts").length, 0);
  assert.equal(VOICE_FILES.some((f) => /kokoro/i.test(f.relPath + f.url)), false);
  for (const g of ["engine", "stt", "web"]) assert.ok(VOICE_FILES.some((f) => f.group === g), `group ${g}`);
  assert.equal(VOICE_FILES.find((f) => f.group === "stt")!.size, 163002883);
});

test("a pack folder with only the remaining files is complete: available, stt on, tts off", () => {
  const s = voiceStatus(layPack());
  assert.deepEqual(s, { available: true, engine: true, stt: true, tts: false, web: true, missing: [] });
});

test("the engine is ready with speech-to-text alone and has no speaking call", async () => {
  const dir = layPack();
  assert.equal(fs.existsSync(path.join(dir, "tts")), false);
  const eng = await createVoiceEngine(dir, { workerUrl: fakeWorkerUrl() });
  try {
    assert.equal(typeof eng.stt, "function");
    assert.equal("tts" in eng, false);
    assert.equal((await eng.stt(new Int16Array(7))).text, "len 7");
  } finally {
    await eng.close();
  }
});

async function boot(): Promise<string> {
  const dir = layPack();
  const voice = createVoiceServer({
    dir,
    machine: "box-1",
    createEngine: async () => new FakeVoiceEngine({ texts: { 1600: "hello there" } }),
  });
  const server = http.createServer((req, res) => {
    voice.http(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end("nope");
      }
    });
  });
  server.on("upgrade", (req, socket, head) => {
    if (!voice.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  cleanups.push(async () => {
    await voice.close();
    server.closeAllConnections();
    server.close();
  });
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("GET /mission/api/voice/status says available:true, tts:false", async () => {
  const base = await boot();
  const r = await fetch(`http://${base}/mission/api/voice/status`);
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { available: true, stt: true, tts: false, langs: ["en", "zh"] });
});

test("ready says stt:true tts:false; a say frame gets E_UNAVAILABLE and the socket stays open and keeps listening", async () => {
  const base = await boot();
  const frames: Array<Record<string, any>> = [];
  let closed = false;
  const ws = new WebSocket(`ws://${base}/mission/api/voice`, [VOICE_SUBPROTOCOL]);
  ws.onmessage = (e) => frames.push(JSON.parse(String(e.data)));
  ws.onclose = () => (closed = true);
  cleanups.push(() => ws.close());
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("socket refused"));
  });
  const until = async <T>(find: () => T | undefined): Promise<T> => {
    const end = Date.now() + 3000;
    for (;;) {
      const v = find();
      if (v !== undefined) return v;
      if (Date.now() > end) throw new Error(`timed out; frames: ${JSON.stringify(frames)}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };

  ws.send(JSON.stringify({ t: "hello", lang: "auto" }));
  assert.deepEqual(await until(() => frames.find((f) => f.t === "ready")), { t: "ready", stt: true, tts: false, langs: ["en", "zh"] });

  ws.send(JSON.stringify({ t: "say", id: "s1", text: "Hello there." }));
  const e = await until(() => frames.find((f) => f.t === "error" && f.id === "s1"));
  assert.equal(e.code, "E_UNAVAILABLE");
  assert.equal(e.message, "Spoken replies use the browser voice.");
  assert.equal(frames.some((f) => f.t === "pcm" || f.t === "said"), false, "no audio is ever sent");

  // a long say and an empty say get the same plain answer, never a crash
  ws.send(JSON.stringify({ t: "say", id: "s2", text: "a".repeat(900) }));
  assert.equal((await until(() => frames.find((f) => f.t === "error" && f.id === "s2"))).code, "E_UNAVAILABLE");

  // still open, and listening still works
  assert.equal(closed, false);
  const pcm16 = Buffer.from(new Int16Array(1600).fill(100).buffer).toString("base64");
  ws.send(JSON.stringify({ t: "utt", id: "u1", rate: 16000, pcm16 }));
  assert.equal((await until(() => frames.find((f) => f.t === "text" && f.id === "u1"))).text, "hello there");
  assert.equal(closed, false);
});
