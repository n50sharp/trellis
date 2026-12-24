import assert from "node:assert/strict";
import test from "node:test";
import { createVoice, splitSentences, float32ToInt16Base64, vadOptionsForLang } from "./voice.mjs";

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


// Barge-in probe: while a sentence is audible, loud sound alone does not cut it; a transcribed probe decides.
const PROBE_S1 = "The mission is running on two machines.";
const PROBE_REPLY = [
  PROBE_S1,
  "The last step finished at three fifteen, and the report is saved in the shared folder.",
  "Do you want me to start the next card now?",
].join(" ");
const PROBE_OWNER = "Wait, stop. check E it 01 machine first, please.";

async function bootProbe({ audible = true } = {}) {
  const env = makeFakeEnv();
  let cancels = 0;
  const synth = { speak() {}, cancel() { cancels += 1; }, getVoices: () => [] };
  const clock = { t: 1_000_000 };
  const transcripts = [];
  const errors = [];
  const v = createVoice({
    doc: env.doc,
    win: env.win,
    wsUrl: "ws://x/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    speechSynthesis: synth,
    WebSocket: env.FakeWebSocket,
    AudioContext: env.FakeAudioContext,
    now: () => clock.t,
    onTranscript: (t) => transcripts.push(t),
    onError: (e) => errors.push(e),
  });
  await v.start();
  const ws = env.sockets[0];
  const emit = (frame) => ws.emit("message", { data: JSON.stringify(frame) });
  emit({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] });
  v.onReply(PROBE_REPLY);
  const u = { text: PROBE_S1, onend: () => {}, onerror: () => {} };
  synth.speak(u);
  if (audible) u.onstart?.({ type: "start" });
  clock.t += 500;
  const vadOpts = env.getVadOpts();
  vadOpts.onSpeechStart();
  return {
    v,
    ws,
    transcripts,
    errors,
    cancels: () => cancels,
    frames(n) {
      for (let i = 0; i < n; i++) {
        clock.t += 32;
        vadOpts.onFrameProcessed({ isSpeech: 0.9, notSpeech: 0.1 }, new Float32Array(512).fill(0.1));
      }
    },
    end: () => vadOpts.onSpeechEnd(new Float32Array(1600)),
    utts: () => ws.sent.filter((f) => f.t === "utt"),
    interrupts: () => ws.sent.filter((f) => f.t === "interrupt"),
    text: (id, text) => emit({ t: "text", id, text, lang: "en", ms: 5 }),
    emit,
  };
}

function firstProbe(p) {
  p.frames(80);
  const [probe] = p.utts();
  assert.ok(probe, "a probe utt frame was sent");
  return probe;
}

test("voice probe: loud sound over an audible sentence sends one probe and cuts nothing", async () => {
  const p = await bootProbe();
  try {
    p.frames(80);
    assert.equal(p.cancels(), 0);
    assert.equal(p.interrupts().length, 0);
    assert.equal(p.utts().length, 1);
    assert.equal(p.utts()[0].rate, 16000);
    assert.equal(typeof p.utts()[0].pcm16, "string");
  } finally {
    p.v.stop();
  }
});

test("voice probe: an echo verdict cuts nothing and allows a second probe", async () => {
  const p = await bootProbe();
  try {
    const probe = firstProbe(p);
    assert.equal(p.utts().length, 1);
    p.text(probe.id, "The mission is running on.");
    assert.equal(p.cancels(), 0);
    assert.deepEqual(p.transcripts, []);
    p.frames(80);
    assert.equal(p.utts().length, 2);
    assert.notEqual(p.utts()[1].id, probe.id);
  } finally {
    p.v.stop();
  }
});

test("voice probe: a longer non-echo verdict cuts before speech end, then the utterance is delivered once", async () => {
  const p = await bootProbe();
  try {
    const probe = firstProbe(p);
    p.text(probe.id, "Wait, stop. check the");
    assert.ok(p.cancels() >= 1);
    assert.ok(p.interrupts().length >= 1);
    assert.deepEqual(p.transcripts, []);
    p.end();
    const last = p.utts().at(-1);
    assert.notEqual(last.id, probe.id);
    p.text(last.id, PROBE_OWNER);
    assert.deepEqual(p.transcripts, [PROBE_OWNER]);
  } finally {
    p.v.stop();
  }
});

for (const verdict of ["", "Mm."]) {
  test(`voice probe: verdict ${JSON.stringify(verdict)} cuts nothing`, async () => {
    const p = await bootProbe();
    try {
      const probe = firstProbe(p);
      p.text(probe.id, verdict);
      assert.equal(p.cancels(), 0);
      assert.equal(p.interrupts().length, 0);
      assert.deepEqual(p.transcripts, []);
    } finally {
      p.v.stop();
    }
  });
}

test("voice probe: an error reply to the probe cuts nothing and is not a voice error", async () => {
  const p = await bootProbe();
  try {
    const probe = firstProbe(p);
    p.emit({ t: "error", id: probe.id, code: "E_BUSY", message: "busy" });
    assert.equal(p.cancels(), 0);
    assert.notEqual(p.v.state, "error");
    assert.deepEqual(p.errors, []);
  } finally {
    p.v.stop();
  }
});

test("voice probe: a verdict that arrives after speech end is ignored", async () => {
  const p = await bootProbe();
  try {
    const probe = firstProbe(p);
    p.end();
    p.text(probe.id, "Wait, stop. check the");
    assert.deepEqual(p.transcripts, []);
    assert.equal(p.cancels(), 0);
  } finally {
    p.v.stop();
  }
});

test("voice probe: a queued sentence that never started playing is cut at once by loud sound", async () => {
  const p = await bootProbe({ audible: false });
  try {
    p.frames(8);
    assert.ok(p.cancels() >= 1);
  } finally {
    p.v.stop();
  }
});

test("voice probe: a whole-utterance echo with no probe verdict yet is neither cut nor posted", async () => {
  const p = await bootProbe();
  try {
    p.frames(10);
    assert.equal(p.cancels(), 0);
    p.end();
    const last = p.utts().at(-1);
    assert.ok(last, "an utt frame was sent at speech end");
    p.text(last.id, "The mission is running on.");
    assert.equal(p.cancels(), 0);
    assert.deepEqual(p.transcripts, []);
  } finally {
    p.v.stop();
  }
});

// Card t_c2e60fe6, owner 17 Dec: the turn ends after 2 s of silence.
const END_OF_SPEECH_LANGS = ["en", "en-US", "EN", "zh", "zh-CN", "auto", undefined, null];

function makeFakeClock(startMs = 10_000) {
  let current = startMs;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => current,
    setTimeout: (fn, delayMs) => {
      const id = nextId++;
      timers.set(id, { at: current + delayMs, fn });
      return id;
    },
    clearTimeout: (id) => { timers.delete(id); },
    advance: (ms) => {
      const target = current + ms;
      for (;;) {
        let due = null;
        for (const [id, t] of timers) {
          if (t.at <= target && (!due || t.at < due[1].at)) due = [id, t];
        }
        if (!due) break;
        timers.delete(due[0]);
        current = due[1].at;
        due[1].fn();
      }
      current = target;
    },
  };
}

async function bootTimed() {
  const env = makeFakeEnv();
  const clock = makeFakeClock();
  const states = [];
  const synth = {
    spoken: [],
    speak(u) { synth.spoken.push(u); },
    cancel() {},
    getVoices: () => [{ lang: "en-US", name: "English", default: true }],
  };
  const voice = createVoice({
    doc: env.doc,
    win: env.win,
    wsUrl: "wss://node.local/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    lang: "en",
    onState: (state) => states.push(state),
    speechSynthesis: synth,
    now: clock.now,
    setTimeout: clock.setTimeout,
    clearTimeout: clock.clearTimeout,
    WebSocket: env.FakeWebSocket,
    AudioContext: env.FakeAudioContext,
  });
  await voice.start();
  const ws = env.sockets[0];
  const emit = (frame) => ws.emit("message", { data: JSON.stringify(frame) });
  emit({ t: "ready", stt: true, tts: true, langs: ["en", "zh"] });
  const silence = (ms) => {
    for (let left = ms; left > 0; left -= 500) {
      clock.advance(Math.min(500, left));
      env.getVadOpts().onFrameProcessed({ isSpeech: 0.05, notSpeech: 0.95 }, new Float32Array(512));
    }
  };
  return { env, clock, states, synth, voice, ws, emit, silence, vadOpts: env.getVadOpts() };
}

test("vadOptionsForLang: end of speech is 2 s of silence for every language", () => {
  for (const lang of END_OF_SPEECH_LANGS) {
    assert.equal(vadOptionsForLang(lang).redemptionMs, 2000, `lang ${String(lang)}`);
  }
});

test("vadOptionsForLang: the other per-language values and thresholds are unchanged", () => {
  for (const lang of END_OF_SPEECH_LANGS) {
    const opts = vadOptionsForLang(lang);
    const zh = typeof lang === "string" && lang.startsWith("zh");
    assert.equal(opts.minSpeechMs, zh ? 120 : 150, `lang ${String(lang)}`);
    assert.equal(opts.preSpeechPadMs, zh ? 200 : 250, `lang ${String(lang)}`);
    assert.equal(opts.positiveSpeechThreshold, 0.5, `lang ${String(lang)}`);
    assert.equal(opts.negativeSpeechThreshold, 0.35, `lang ${String(lang)}`);
  }
});

test("voice: the echo-guard detector values while Trellis speaks are unchanged", async () => {
  const { env, voice, emit } = await bootTimed();
  const applied = [];
  env.getVadInstance().setOptions = (opts) => applied.push(opts);
  const [id] = voice.say("Hello there.", "en");
  assert.deepEqual(applied, []);
  const pcm16 = float32ToInt16Base64(new Float32Array([0.1, -0.1]));
  emit({ t: "pcm", id, seq: 0, rate: 24000, pcm16, last: false });
  assert.deepEqual(applied, [
    { positiveSpeechThreshold: 0.8, negativeSpeechThreshold: 0.65, minSpeechMs: 250 },
  ]);
  voice.stop();
});

for (const lang of ["en", "zh"]) {
  test(`voice: the 2 s end-of-speech window reaches vad-web for lang ${lang}`, async () => {
    const env = makeFakeEnv();
    const voice = createVoice({
      doc: env.doc,
      win: env.win,
      wsUrl: "wss://node.local/mission/api/voice",
      assetsBase: "/mission/api/voice/assets",
      lang,
      WebSocket: env.FakeWebSocket,
      AudioContext: env.FakeAudioContext,
    });
    await voice.start();
    const { redemptionMs } = env.getVadOpts();
    voice.stop();
    assert.equal(redemptionMs, 2000);
  });
}

test("voice: state stays 'hearing you' during the silent wait, until vad-web ends the speech", async () => {
  const { states, voice, ws, silence, vadOpts } = await bootTimed();
  const utts = () => ws.sent.filter((f) => f.t === "utt").length;
  vadOpts.onSpeechStart();
  assert.equal(voice.state, "hearing you");
  silence(1500);
  assert.equal(voice.state, "hearing you");
  assert.equal(utts(), 0);
  assert.ok(!states.includes("thinking"));
  vadOpts.onSpeechEnd(new Float32Array(1600));
  assert.equal(utts(), 1);
  assert.equal(voice.state, "thinking");
  voice.stop();
});

test("voice: a 2 s pause does not let the ack or an announcement speak early", async () => {
  const { clock, synth, voice, emit, silence, vadOpts } = await bootTimed();

  // Ack: armed at 0 s, owner talks again at 1.5 s, the silent pause 1.5-3.5 s spans the 3 s deadline.
  emit({ t: "text", id: "utt_0", text: "What is the status?", lang: "en" });
  clock.advance(1500);
  vadOpts.onSpeechStart();
  silence(2000);
  assert.deepEqual(synth.spoken, []);

  // Announcement: clear replyPending first, so only the owner-speaking guard can hold it back.
  voice.onReply("");
  voice.onAnnouncement("Mission alpha finished.");
  silence(2000);
  assert.deepEqual(synth.spoken, []);
  vadOpts.onSpeechEnd(new Float32Array(0));
  clock.advance(699);
  assert.deepEqual(synth.spoken, []);
  clock.advance(1);
  assert.deepEqual(synth.spoken.map((u) => u.text), ["Mission alpha finished."]);
  voice.stop();
});
