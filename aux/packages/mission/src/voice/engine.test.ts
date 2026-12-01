// R77 (v0.11.2): tests for the voice engine's main-thread side. A fake worker module (a tiny .mjs written to a temp
// folder) speaks the same message protocol as engine_worker.ts, so no model is loaded. Real worker_threads, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import { VOICE_FILES } from "./assets.ts";
import { judge, speechLikeClip, TARGETS } from "../../../../../scripts/voice-bench.mjs";
import { createVoiceEngine, VOICE_OFF_MESSAGE, type VoiceEngine } from "./engine.ts";
import { FakeVoiceEngine } from "./fake_engine.ts";

const tmp: string[] = [];
function mk(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "voice-engine-"));
  tmp.push(d);
  return d;
}
afterEach(() => {
  for (const d of tmp.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** A pack folder with every engine and stt file present (empty files): enough for the "is it installed" check. */
function fakePack(): string {
  const dir = mk();
  for (const f of VOICE_FILES) {
    if (f.group === "web") continue;
    for (const k of f.archive!.keep) {
      const p = path.join(dir, ...f.relPath.split("/"), ...k.split("/").filter(Boolean));
      if (k.endsWith("/")) fs.mkdirSync(p, { recursive: true });
      else {
        fs.mkdirSync(path.dirname(p), { recursive: true });
        fs.writeFileSync(p, "x");
      }
    }
  }
  return dir;
}

/** A worker module that follows the protocol. `script` is the body of the message handler (msg, port in scope). */
function fakeWorker(handlerBody: string, opts: { initDelayMs?: number } = {}): URL {
  const dir = mk();
  const file = path.join(dir, "fake_worker.mjs");
  fs.writeFileSync(
    file,
    `import { parentPort, workerData } from "node:worker_threads";
const port = parentPort;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
port.on("message", async (msg) => {
  if (msg.type === "init") { await sleep(${opts.initDelayMs ?? 0}); port.postMessage({ type: "ready" }); return; }
  if (msg.type === "close") { process.exit(0); }
  ${handlerBody}
});
`,
  );
  return new URL(`file://${file}`);
}

const ECHO = `
  if (msg.type === "stt") {
    const t0 = Date.now();
    await sleep(60);
    port.postMessage({ type: "stt_result", id: msg.id, text: "len " + msg.pcm.length, lang: "en", ms: Date.now() - t0, at: Date.now() });
  }
`;

describe("createVoiceEngine", () => {
  it("rejects with E_VOICE_OFF and a plain message when the pack folder is empty", async () => {
    await assert.rejects(createVoiceEngine(mk(), { workerUrl: fakeWorker(ECHO) }), (e: NodeJS.ErrnoException) => {
      assert.equal(e.code, "E_VOICE_OFF");
      assert.equal(e.message, "voice pack not installed on this machine");
      assert.equal(VOICE_OFF_MESSAGE, e.message);
      return true;
    });
  });

  it("rejects with E_VOICE_OFF when the folder does not exist, and when only part of the pack is there", async () => {
    await assert.rejects(createVoiceEngine(path.join(mk(), "nope"), { workerUrl: fakeWorker(ECHO) }), { code: "E_VOICE_OFF" });
    const dir = fakePack();
    fs.rmSync(path.join(dir, "stt"), { recursive: true, force: true });
    await assert.rejects(createVoiceEngine(dir, { workerUrl: fakeWorker(ECHO) }), { code: "E_VOICE_OFF" });
  });

  it("stt returns what the worker sent", async () => {
    const dir = fakePack();
    const w = fakeWorker(`
      if (msg.type === "stt") port.postMessage({ type: "stt_result", id: msg.id, text: "hi", lang: "en", ms: 3 });
    `);
    const eng = await createVoiceEngine(dir, { workerUrl: w, numThreads: 3 });
    try {
      const r = await eng.stt(new Int16Array(16000));
      assert.deepEqual(r, { text: "hi", lang: "en", ms: 3 });
    } finally {
      await eng.close();
    }
  });

  it("passes dir and numThreads (default 2) to the worker in the init message", async () => {
    const dir = fakePack();
    // This fake echoes the init message it got in the text of every stt result.
    const echoInit = fakeWorkerEchoInit();
    const a = await createVoiceEngine(dir, { workerUrl: echoInit });
    const b = await createVoiceEngine(dir, { workerUrl: echoInit, numThreads: 5 });
    try {
      assert.deepEqual(JSON.parse((await a.stt(new Int16Array(1))).text), { dir, numThreads: 2 });
      assert.deepEqual(JSON.parse((await b.stt(new Int16Array(1))).text), { dir, numThreads: 5 });
    } finally {
      await a.close();
      await b.close();
    }
  });

  it("runs one stt at a time: a second call waits until the first has finished", async () => {
    const eng = await createVoiceEngine(fakePack(), { workerUrl: fakeWorker(ECHO) });
    try {
      const order: string[] = [];
      const p1 = eng.stt(new Int16Array(10)).then((r) => (order.push("1:" + r.text), r));
      const p2 = eng.stt(new Int16Array(20)).then((r) => (order.push("2:" + r.text), r));
      const [r1, r2] = await Promise.all([p1, p2]);
      assert.deepEqual(order, ["1:len 10", "2:len 20"]);
      assert.equal(r1.text, "len 10");
      assert.equal(r2.text, "len 20");
    } finally {
      await eng.close();
    }
  });

  it("never has two stt requests inside the worker at once", async () => {
    // The worker reports how many requests were in flight when each one arrived.
    const w = fakeWorker(`
      if (msg.type === "stt") {
        globalThis.inflight = (globalThis.inflight ?? 0) + 1;
        const seen = globalThis.inflight;
        await sleep(40);
        globalThis.inflight--;
        port.postMessage({ type: "stt_result", id: msg.id, text: String(seen), lang: "en", ms: 40 });
      }
    `);
    const eng = await createVoiceEngine(fakePack(), { workerUrl: w });
    try {
      const rs = await Promise.all([1, 2, 3].map(() => eng.stt(new Int16Array(4))));
      assert.deepEqual(rs.map((r) => r.text), ["1", "1", "1"]);
    } finally {
      await eng.close();
    }
  });

  it("an error from the worker rejects only that call; the engine keeps working", async () => {
    const w = fakeWorker(`
      if (msg.type === "stt" && msg.pcm.length === 1) port.postMessage({ type: "error", id: msg.id, message: "bad audio" });
      else if (msg.type === "stt") port.postMessage({ type: "stt_result", id: msg.id, text: "ok", lang: "en", ms: 1 });
    `);
    const eng = await createVoiceEngine(fakePack(), { workerUrl: w });
    try {
      await assert.rejects(eng.stt(new Int16Array(1)), /bad audio/);
      assert.equal((await eng.stt(new Int16Array(5))).text, "ok");
    } finally {
      await eng.close();
    }
  });

  it("rejects creation when the worker cannot load the pack (fatal message)", async () => {
    const dir = fakePack();
    const w = fakeWorkerFatal("could not load the speech models");
    await assert.rejects(createVoiceEngine(dir, { workerUrl: w }), /could not load the speech models/);
  });

  it("close() ends the worker, rejects waiting and later calls, and can be called twice", async () => {
    const w = fakeWorker(`
      if (msg.type === "stt") { await sleep(10000); }
    `);
    const eng = await createVoiceEngine(fakePack(), { workerUrl: w });
    const hung = assert.rejects(eng.stt(new Int16Array(2)), /closed/);
    const queued = assert.rejects(eng.stt(new Int16Array(3)), /closed/);
    await new Promise((r) => setTimeout(r, 50));
    const t0 = Date.now();
    await eng.close();
    assert.ok(Date.now() - t0 < 3000, "close must not wait for the running job");
    await hung;
    await queued;
    await assert.rejects(eng.stt(new Int16Array(1)), /closed/);
    await eng.close();
  });

  it("a worker that dies by itself rejects the running call", async () => {
    const w = fakeWorker(`
      if (msg.type === "stt") process.exit(3);
    `);
    const eng = await createVoiceEngine(fakePack(), { workerUrl: w });
    await assert.rejects(eng.stt(new Int16Array(2)), /stopped/);
    await eng.close();
  });

  it("copies the audio it is given, so the caller's buffer is still usable", async () => {
    const eng = await createVoiceEngine(fakePack(), { workerUrl: fakeWorker(ECHO) });
    try {
      const pcm = new Int16Array(8).fill(5);
      await eng.stt(pcm);
      assert.equal(pcm.length, 8);
      assert.equal(pcm[0], 5);
    } finally {
      await eng.close();
    }
  });
});

function fakeWorkerEchoInit(): URL {
  const dir = mk();
  const file = path.join(dir, "fake_worker_init.mjs");
  fs.writeFileSync(
    file,
    `import { parentPort } from "node:worker_threads";
let init = null;
parentPort.on("message", (msg) => {
  if (msg.type === "init") { init = { dir: msg.dir, numThreads: msg.numThreads }; parentPort.postMessage({ type: "ready" }); }
  else if (msg.type === "stt") parentPort.postMessage({ type: "stt_result", id: msg.id, text: JSON.stringify(init), lang: "en", ms: 0 });
  else if (msg.type === "close") process.exit(0);
});
`,
  );
  return new URL(`file://${file}`);
}

function fakeWorkerFatal(message: string): URL {
  const dir = mk();
  const file = path.join(dir, "fake_worker_fatal.mjs");
  fs.writeFileSync(
    file,
    `import { parentPort } from "node:worker_threads";
parentPort.on("message", (msg) => { if (msg.type === "init") parentPort.postMessage({ type: "fatal", message: ${JSON.stringify(message)} }); });
`,
  );
  return new URL(`file://${file}`);
}

describe("FakeVoiceEngine", () => {
  it("gives the same fixed text for the same audio length and different text for another length", async () => {
    const f: VoiceEngine = new FakeVoiceEngine();
    const a = await f.stt(new Int16Array(16000));
    const b = await f.stt(new Int16Array(16000));
    const c = await f.stt(new Int16Array(32000));
    assert.equal(a.text, b.text);
    assert.notEqual(a.text, c.text);
    assert.equal(a.lang, "en");
  });
  it("can be told what to hear per length, and has no speaking call (R90)", async () => {
    const f = new FakeVoiceEngine({ texts: { 100: "what is the plan" } });
    assert.equal((await f.stt(new Int16Array(100))).text, "what is the plan");
    assert.equal("tts" in f, false);
  });
  it("close() makes later calls fail", async () => {
    const f = new FakeVoiceEngine();
    await f.close();
    await assert.rejects(f.stt(new Int16Array(1)), /closed/);
  });
});

describe("the real worker module", () => {
  it("answers a broken pack with a plain error instead of hanging (engine_worker.ts loads and reports fatal)", async () => {
    // The pack files are one-byte stand-ins, so the real worker starts, cannot load the engine file, and says so.
    await assert.rejects(createVoiceEngine(fakePack()), (e: Error) => {
      assert.notEqual((e as NodeJS.ErrnoException).code, "E_VOICE_OFF");
      assert.ok(e.message.length > 0);
      return true;
    });
  });
});

describe("voice-bench helpers", () => {
  it("makes a 5 s speech-like clip at 16 kHz that is not silent and stays inside 16-bit range", () => {
    const pcm = speechLikeClip(5);
    assert.equal(pcm.length, 80000);
    assert.ok(Math.max(...pcm) > 3000 && Math.max(...pcm) < 32767);
  });
  it("judges against the targets: speech-to-text speed and cores (R90: no speaking target)", () => {
    const good = { stt_worst_ms_per_5s: 500, avg_cores: 0.9 };
    assert.deepEqual(judge(good), []);
    assert.equal("tts_first_audio_ms" in TARGETS, false);
    assert.equal(judge({ ...good, stt_worst_ms_per_5s: TARGETS.stt_ms_per_5s + 1 }).length, 1);
    assert.equal(judge({ stt_worst_ms_per_5s: 9999, avg_cores: 3 }).length, 2);
  });
});
