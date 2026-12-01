import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createVoice, splitSentences, float32ToInt16Base64 } from "./voice.mjs";

function makeFakeEnv({
  vadDestroyThrows = false,
  wsCloseThrows = false,
  getUserMediaRejects = false,
  vadNewRejects = false,
} = {}) {
  const tracks = [
    { enabled: true, stopped: false, stop: () => { tracks[0].stopped = true; } },
  ];
  const stream = { getTracks: () => tracks };
  let getUserMediaArgs = null;

  const win = {
    navigator: {
      mediaDevices: {
        getUserMedia: async (constraints) => {
          getUserMediaArgs = constraints;
          if (getUserMediaRejects) throw new Error("mic denied");
          return stream;
        },
      },
    },
    vad: null,
  };

  let vadOpts = null;
  let vadInstance = null;
  const scriptTags = [];
  const doc = {
    head: {
      appendChild: (el) => {
        scriptTags.push(el);
        // Simulate classic script load registering global vad.MicVAD
        win.vad = {
          MicVAD: {
            new: async (opts) => {
              vadOpts = opts;
              if (vadNewRejects) throw new Error("vad init failed");
              vadInstance = {
                started: false,
                paused: false,
                destroyed: false,
                start: () => { vadInstance.started = true; vadInstance.paused = false; },
                pause: () => { vadInstance.paused = true; },
                destroy: () => {
                  vadInstance.destroyed = true;
                  if (vadDestroyThrows) throw new Error("vad destroy boom");
                },
              };
              return vadInstance;
            },
          },
        };
        if (typeof el.onload === "function") el.onload();
        return el;
      },
    },
    createElement: (tag) => ({ tag, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } }),
  };

  const sockets = [];
  class FakeWebSocket {
    static OPEN = 1;
    static CLOSED = 3;
    constructor(url, protocols) {
      this.url = url;
      this.protocols = protocols;
      this.readyState = FakeWebSocket.OPEN;
      this.sent = [];
      this.closed = false;
      this.listeners = new Map();
      sockets.push(this);
    }
    addEventListener(ev, fn) {
      if (!this.listeners.has(ev)) this.listeners.set(ev, []);
      this.listeners.get(ev).push(fn);
    }
    removeEventListener(ev, fn) {
      const list = this.listeners.get(ev);
      if (list) this.listeners.set(ev, list.filter((f) => f !== fn));
    }
    emit(ev, data) {
      for (const fn of this.listeners.get(ev) || []) fn(data);
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
      this.readyState = FakeWebSocket.CLOSED;
      if (wsCloseThrows) throw new Error("ws close boom");
    }
  }

  const audioSources = [];
  class FakeAudioContext {
    constructor() {
      this.sampleRate = 24000;
      this.currentTime = 0;
      this.state = "running";
      this.destination = {};
      this.closed = false;
    }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; this.state = "closed"; return Promise.resolve(); }
    createBuffer(_ch, len, rate) {
      const buf = new Float32Array(len);
      return { length: len, duration: len / rate, getChannelData: () => buf };
    }
    createBufferSource() {
      const s = {
        buffer: null,
        startedAt: null,
        stopped: false,
        onended: null,
        connect: () => {},
        disconnect: () => {},
        start: (t) => { s.startedAt = t; },
        stop: () => { s.stopped = true; },
      };
      audioSources.push(s);
      return s;
    }
  }

  return {
    win,
    doc,
    tracks,
    scriptTags,
    sockets,
    audioSources,
    FakeWebSocket,
    FakeAudioContext,
    getUserMediaArgs: () => getUserMediaArgs,
    getVadOpts: () => vadOpts,
    getVadInstance: () => vadInstance,
  };
}

test("splitSentences: English and Chinese punctuation and long comma split", () => {
  assert.deepEqual(splitSentences(""), []);
  assert.deepEqual(splitSentences("   "), []);
  assert.deepEqual(
    splitSentences("Hello world! How are you? Fine."),
    ["Hello world!", "How are you?", "Fine."],
  );
  assert.deepEqual(
    splitSentences("你好！今天怎么样？我很好。"),
    ["你好！", "今天怎么样？", "我很好。"],
  );

  // Long sentence > 200 chars split at comma near 200 chars, never > 400 chars
  const partA = "a".repeat(120) + ", " + "b".repeat(70) + ", ";
  const partB = "c".repeat(120) + ".";
  const parts = splitSentences(partA + partB);
  assert.equal(parts.length, 2);
  assert.ok(parts[0].length <= 220);
  assert.ok(parts.every((p) => p.length > 0 && p.length <= 400));

  // Long Chinese sentence split at Chinese comma near 200 chars
  const zhA = "你".repeat(190) + "，" + "好".repeat(80) + "。";
  const zhParts = splitSentences(zhA);
  assert.equal(zhParts.length, 2);
  assert.ok(zhParts.every((p) => p.length > 0 && p.length <= 400));
});

test("voice: lifecycle, utt frame shape, say(), interrupt(), and state transitions", async () => {
  const env = makeFakeEnv();
  const states = [];
  const transcripts = [];

  const voice = createVoice({
    doc: env.doc,
    win: env.win,
    wsUrl: "wss://node.local/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    onTranscript: (text, lang) => transcripts.push({ text, lang }),
    onState: (state, reason) => states.push({ state, reason }),
    WebSocket: env.FakeWebSocket,
    AudioContext: env.FakeAudioContext,
  });

  assert.equal(voice.state, "off");
  await voice.start();

  // Mic constraints
  assert.deepEqual(env.getUserMediaArgs(), {
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
  });

  // vad-web loaded from assetsBase classic script tag, never CDN
  assert.equal(env.scriptTags.length, 1);
  assert.equal(env.scriptTags[0].src, "/mission/api/voice/assets/bundle.min.js");
  assert.equal(env.getVadOpts().baseAssetPath, "/mission/api/voice/assets/");
  assert.equal(env.getVadOpts().onnxWASMBasePath, "/mission/api/voice/assets/");
  assert.equal(env.getVadOpts().model, "v5");

  // WebSocket opened with trellis-voice.v1
  const ws = env.sockets[0];
  assert.equal(ws.url, "wss://node.local/mission/api/voice");
  assert.equal(ws.protocols, "trellis-voice.v1");

  // Open -> hello
  ws.emit("open", {});
  assert.deepEqual(ws.sent[0], { t: "hello", lang: "auto" });

  // Ready -> listening
  ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: true, langs: ["en", "zh"] }) });
  assert.equal(voice.state, "listening");
  assert.equal(env.getVadInstance().started, true);

  // Speech start -> hearing you; speech end -> utt + thinking
  env.getVadOpts().onSpeechStart();
  assert.equal(voice.state, "hearing you");

  env.getVadOpts().onSpeechEnd(new Float32Array([0, 0.5, -0.5, 1.0]));
  assert.equal(voice.state, "thinking");
  const utt = ws.sent[1];
  assert.equal(utt.t, "utt");
  assert.equal(typeof utt.id, "string");
  assert.equal(utt.rate, 16000);
  assert.equal(typeof utt.pcm16, "string");
  assert.ok(utt.pcm16.length > 0);

  // text frame -> onTranscript
  ws.emit("message", { data: JSON.stringify({ t: "text", id: utt.id, text: "hello", lang: "en", ms: 42 }) });
  assert.deepEqual(transcripts, [{ text: "hello", lang: "en" }]);

  // say() splits sentences and sends in order
  const sayIds = voice.say("First sentence. Second sentence!", "en");
  assert.equal(sayIds.length, 2);
  assert.deepEqual(ws.sent[2], { t: "say", id: sayIds[0], text: "First sentence.", lang: "en" });
  assert.deepEqual(ws.sent[3], { t: "say", id: sayIds[1], text: "Second sentence!", lang: "en" });

  // pcm frame -> speaking; interrupt() -> drops late pcm for interrupted id
  const pcmB64 = float32ToInt16Base64(new Float32Array([0.1, -0.1]));
  ws.emit("message", { data: JSON.stringify({ t: "pcm", id: sayIds[0], seq: 0, rate: 24000, pcm16: pcmB64, last: false }) });
  assert.equal(voice.state, "speaking");
  assert.equal(env.audioSources.length, 1);

  voice.interrupt();
  assert.equal(env.audioSources[0].stopped, true);
  assert.deepEqual(ws.sent[4], { t: "interrupt" });

  // Late pcm for interrupted id is dropped
  ws.emit("message", { data: JSON.stringify({ t: "pcm", id: sayIds[0], seq: 1, rate: 24000, pcm16: pcmB64, last: true }) });
  assert.equal(env.audioSources.length, 1);

  // Mute / unmute
  voice.mute(true);
  assert.equal(voice.state, "muted");
  assert.equal(env.tracks[0].enabled, false);
  voice.mute(false);
  assert.equal(voice.state, "listening");
  assert.equal(env.tracks[0].enabled, true);

  // Stop sends bye, closes socket & mic
  voice.stop();
  assert.equal(voice.state, "off");
  assert.equal(env.tracks[0].stopped, true);
  assert.equal(ws.closed, true);
  assert.deepEqual(ws.sent[5], { t: "bye" });
});

test("voice: teardown after a throw closes mic and socket", async () => {
  const env = makeFakeEnv({ vadDestroyThrows: true, wsCloseThrows: true });
  const voice = createVoice({
    doc: env.doc,
    win: env.win,
    wsUrl: "wss://node.local/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    WebSocket: env.FakeWebSocket,
    AudioContext: env.FakeAudioContext,
  });

  await voice.start();
  // Should not throw even though vad.destroy() and ws.close() throw
  voice.stop();
  assert.equal(voice.state, "off");
  assert.equal(env.tracks[0].stopped, true);
  assert.equal(env.sockets[0].closed, true);

  // Also test partial start() failure: vad.new rejects after getUserMedia succeeded
  const env2 = makeFakeEnv({ vadNewRejects: true });
  const states2 = [];
  const voice2 = createVoice({
    doc: env2.doc,
    win: env2.win,
    wsUrl: "wss://node.local/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    onState: (s, reason) => states2.push({ s, reason }),
    WebSocket: env2.FakeWebSocket,
    AudioContext: env2.FakeAudioContext,
  });
  await voice2.start();
  assert.equal(voice2.state, "error");
  assert.equal(env2.tracks[0].stopped, true);
  assert.ok(states2.some((x) => x.s === "error" && /vad init failed/.test(x.reason)));
});

test("voice: no innerHTML in voice.mjs", () => {
  const src = readFileSync(fileURLToPath(new URL("./voice.mjs", import.meta.url)), "utf8");
  assert.equal(/innerHTML/i.test(src), false);
});
