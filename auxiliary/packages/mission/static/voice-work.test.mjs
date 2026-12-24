// R77 talking-while-work-runs tests: 3 s 'Working on it.' ack, tool status in state line,
// announcement queue with SpeechTiming (5 guards, 5 s snapshot, 700 ms hangover, 30 s recovery),
// once-only requeue on interrupt, 2-minute expiry, and in-memory receipts.
import assert from "node:assert/strict";
import test from "node:test";
import { createVoice, isSpeechTimingQuiet } from "./voice.mjs";

function makeFakeClock(startMs = 10_000) {
  let current = startMs;
  let nextId = 1;
  const timers = new Map();

  function setTimer(fn, delayMs) {
    const id = nextId++;
    timers.set(id, { id, at: current + Math.max(0, Number(delayMs) || 0), fn });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function advance(ms) {
    const target = current + ms;
    while (true) {
      let earliest = null;
      for (const t of timers.values()) {
        if (t.at <= target && (!earliest || t.at < earliest.at || (t.at === earliest.at && t.id < earliest.id))) {
          earliest = t;
        }
      }
      if (!earliest) break;
      timers.delete(earliest.id);
      current = earliest.at;
      earliest.fn();
    }
    current = target;
  }

  return {
    now: () => current,
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    advance,
  };
}

function makeEnv() {
  const clock = makeFakeClock();
  const statusEl = {
    className: "voice-status assist-voice-status",
    textContent: "",
    hidden: true,
    dataset: {},
  };
  const win = {
    navigator: {
      mediaDevices: {
        getUserMedia: async () => ({ getTracks: () => [{ enabled: true, stop() {} }] }),
      },
    },
    vad: null,
  };
  const doc = {
    head: {
      appendChild: (el) => {
        win.vad = {
          MicVAD: {
            new: async (opts) => {
              env.vadOpts = opts;
              const inst = {
                start() {},
                pause() {},
                destroy() {},
                setOptions() {},
              };
              env.vad = inst;
              return inst;
            },
          },
        };
        el.onload?.();
      },
    },
    createElement: (tag) => ({
      tag,
      className: "",
      textContent: "",
      attrs: {},
      children: [],
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k] ?? null; },
      appendChild(c) { this.children.push(c); return c; },
    }),
    querySelectorAll: () => [],
    querySelector: (sel) => (sel === ".assist-voice-status" ? statusEl : null),
  };

  const sockets = [];
  class FakeWebSocket {
    constructor(url, proto) {
      this.url = url;
      this.proto = proto;
      this.readyState = 1;
      this.sent = [];
      this.l = new Map();
      sockets.push(this);
    }
    addEventListener(ev, fn) { this.l.set(ev, [...(this.l.get(ev) || []), fn]); }
    emit(ev, data) { for (const fn of this.l.get(ev) || []) fn(data); }
    send(d) { this.sent.push(JSON.parse(d)); }
    close() { this.readyState = 3; }
  }

  class FakeAudioContext {
    constructor() { this.sampleRate = 24000; this.currentTime = 0; this.state = "running"; this.destination = {}; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    createBuffer(_c, len, rate) { const b = new Float32Array(len); return { duration: len / rate, getChannelData: () => b }; }
    createBufferSource() {
      return { onended: null, connect() {}, disconnect() {}, start() {}, stop() {} };
    }
  }

  const voices = [
    { lang: "en-US", name: "English", default: true },
    { lang: "zh-CN", name: "Chinese" },
  ];
  const synth = {
    spoken: [],
    cancels: 0,
    speak(u) { synth.spoken.push(u); },
    cancel() { synth.cancels += 1; },
    getVoices: () => voices,
  };

  const env = { clock, win, doc, statusEl, sockets, synth, FakeWebSocket, FakeAudioContext, vad: null, vadOpts: null };
  return env;
}

async function boot(env) {
  const transcripts = [];
  const states = [];
  const v = createVoice({
    doc: env.doc,
    win: env.win,
    wsUrl: "ws://x/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    speechSynthesis: env.synth,
    WebSocket: env.FakeWebSocket,
    AudioContext: env.FakeAudioContext,
    now: env.clock.now,
    setTimeout: env.clock.setTimeout,
    clearTimeout: env.clock.clearTimeout,
    onTranscript: (t, l) => transcripts.push({ t, l }),
    onState: (s, reason) => states.push({ s, reason }),
  });
  await v.start();
  const ws = env.sockets[0];
  ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });
  return { v, ws, transcripts, states };
}

function talkOver(env) {
  env.vadOpts.onSpeechStart();
  for (let i = 0; i < 8; i++) {
    env.vadOpts.onFrameProcessed({ isSpeech: 0.9, notSpeech: 0.1 }, new Float32Array(512));
  }
}

test("3 s ack: said once after 3 s in the question language, and not when the reply comes earlier", async () => {
  const env = makeEnv();
  const { v, ws } = await boot(env);

  // English question -> Working on it.
  ws.emit("message", { data: JSON.stringify({ t: "text", id: "utt_1", text: "What is the status?", lang: "en" }) });
  env.clock.advance(2999);
  assert.equal(env.synth.spoken.length, 0, "not spoken before 3 s");
  env.clock.advance(1);
  assert.equal(env.synth.spoken.length, 1, "spoken once at 3 s");
  assert.equal(env.synth.spoken[0].text, "Working on it.");
  assert.match(env.synth.spoken[0].lang, /^en/i);
  env.synth.spoken[0].onend?.();

  env.clock.advance(5000);
  assert.equal(env.synth.spoken.length, 1, "never repeated for the same question");
  v.onReply("All systems are green.");

  // Chinese question -> 正在处理。
  ws.emit("message", { data: JSON.stringify({ t: "text", id: "utt_2", text: "现在怎么样", lang: "zh" }) });
  env.clock.advance(3000);
  assert.equal(env.synth.spoken.length, 2);
  assert.equal(env.synth.spoken[1].text, "正在处理。");
  assert.match(env.synth.spoken[1].lang, /^zh/i);
  env.synth.spoken[1].onend?.();
  v.onReply("一切正常。");

  // Reply arrives before 3 s -> ack is cancelled
  ws.emit("message", { data: JSON.stringify({ t: "text", id: "utt_3", text: "Quick check", lang: "en" }) });
  env.clock.advance(1500);
  v.onReply("Done.");
  env.clock.advance(3000);
  assert.equal(env.synth.spoken.length, 2, "no ack when reply arrives before 3 s");

  v.stop();
});

test("tool status: shows 'Using <tool>...' in the state line and is not spoken", async () => {
  const env = makeEnv();
  const { v, states } = await boot(env);

  v.onToolStatus("read_file");
  assert.equal(env.statusEl.textContent, "Using read_file...");
  assert.equal(env.statusEl.hidden, false);
  assert.equal(states.at(-1).reason, "Using read_file...");
  assert.equal(env.synth.spoken.length, 0, "tool status is never spoken");

  v.onToolStatus(null);
  assert.equal(states.at(-1).s, "listening");
  assert.equal(states.at(-1).reason, undefined);

  v.stop();
});

test("announcement: waits while the owner talks (plus 700 ms hangover) and plays after", async () => {
  const env = makeEnv();
  const { v } = await boot(env);

  // Owner starts speaking
  env.vadOpts.onSpeechStart();
  v.onAnnouncement("Mission alpha finished.");
  assert.equal(env.synth.spoken.length, 0, "deferred while owner is speaking");
  assert.equal(v.receipts.deferred.length, 1);

  // Owner stops speaking at t + 500 ms -> 700 ms voiced hangover must still block
  env.clock.advance(500);
  env.vadOpts.onSpeechEnd(new Float32Array(0));
  env.clock.advance(699);
  assert.equal(env.synth.spoken.length, 0, "still blocked during 700 ms voiced hangover");

  // At 700 ms hangover, announcement plays
  env.clock.advance(1);
  assert.equal(env.synth.spoken.length, 1);
  assert.equal(env.synth.spoken[0].text, "Mission alpha finished.");
  env.synth.spoken[0].onend?.();
  assert.equal(v.receipts.spoken.length, 1);

  v.stop();
});

test("announcement: waits while reply pending, utterance being sent, or tool running", async () => {
  const env = makeEnv();
  const { v, ws } = await boot(env);

  // 1. tool running
  v.onToolStatus("bash");
  v.onAnnouncement("First alert.");
  assert.equal(env.synth.spoken.length, 0);
  v.onToolStatus(null);
  assert.equal(env.synth.spoken.length, 1);
  assert.equal(env.synth.spoken[0].text, "First alert.");
  env.synth.spoken[0].onend?.();

  // 2. reply pending
  v.onAgentBusy(true);
  v.onAnnouncement("Second alert.");
  assert.equal(env.synth.spoken.length, 1);
  v.onAgentBusy(false);
  assert.equal(env.synth.spoken.length, 2);
  assert.equal(env.synth.spoken[1].text, "Second alert.");
  env.synth.spoken[1].onend?.();

  // 3. utterance being sent
  env.vadOpts.onSpeechStart();
  env.vadOpts.onSpeechEnd(new Float32Array(1600)); // sends utt
  env.clock.advance(700); // hangover passed, but utt still in flight
  v.onAnnouncement("Third alert.");
  assert.equal(env.synth.spoken.length, 2);
  ws.emit("message", { data: JSON.stringify({ t: "text", id: "utt_1", text: "", lang: "en" }) });
  assert.equal(env.synth.spoken.length, 3);
  assert.equal(env.synth.spoken[2].text, "Third alert.");
  env.synth.spoken[2].onend?.();

  v.stop();
});

test("announcement: interrupted -> requeued once, second interrupt drops it", async () => {
  const env = makeEnv();
  const { v } = await boot(env);

  v.onAnnouncement("Watch alert: build failed.");
  assert.equal(env.synth.spoken.length, 1);

  // First interruption -> requeued once
  talkOver(env);
  assert.equal(env.synth.cancels, 1);
  assert.equal(v.receipts.interrupted.length, 1);

  // Owner finishes speaking + 700 ms hangover -> plays again
  env.vadOpts.onSpeechEnd(new Float32Array(0));
  env.clock.advance(700);
  assert.equal(env.synth.spoken.length, 2, "requeued once and played again");
  assert.equal(env.synth.spoken[1].text, "Watch alert: build failed.");

  // Second interruption -> NOT requeued again
  talkOver(env);
  assert.equal(v.receipts.interrupted.length, 2);
  env.vadOpts.onSpeechEnd(new Float32Array(0));
  env.clock.advance(700);
  assert.equal(env.synth.spoken.length, 2, "dropped after second interruption");
  assert.equal(v.receipts.spoken.length, 0);

  v.stop();
});

test("announcement: older than 2 minutes is dropped", async () => {
  const env = makeEnv();
  const { v } = await boot(env);

  v.onAgentBusy(true);
  v.onAnnouncement("Stale mission result.");
  assert.equal(env.synth.spoken.length, 0);
  assert.equal(v.receipts.deferred.length, 1);

  // Advance > 2 minutes (120,001 ms)
  env.clock.advance(120_001);
  v.onAgentBusy(false);
  assert.equal(env.synth.spoken.length, 0, "dropped when older than 2 minutes");
  assert.equal(v.receipts.spoken.length, 0);

  v.stop();
});

test("SpeechTiming: 30 s recovery if a stop event is missed", async () => {
  const env = makeEnv();
  const { v } = await boot(env);

  // Missed onSpeechEnd
  env.vadOpts.onSpeechStart();
  env.clock.advance(5000);
  v.onAnnouncement("Recovered alert.");
  assert.equal(env.synth.spoken.length, 0);

  // At 29,999 ms from speechStart: still blocked
  env.clock.advance(24_999);
  assert.equal(env.synth.spoken.length, 0);

  // At 30,000 ms from speechStart: recovered and spoken
  env.clock.advance(1);
  assert.equal(env.synth.spoken.length, 1);
  assert.equal(env.synth.spoken[0].text, "Recovered alert.");
  env.synth.spoken[0].onend?.();
  assert.equal(v.receipts.spoken.length, 1);

  v.stop();
});

test("SpeechTiming: snapshot must be at most 5 s old and all five guards false", () => {
  const base = {
    at: 1000,
    ownerSpeaking: false,
    playbackActive: false,
    replyPending: false,
    utteranceBeingSent: false,
    toolRunning: false,
  };
  assert.equal(isSpeechTimingQuiet(base, 6000), true, "exactly 5 s old is allowed");
  assert.equal(isSpeechTimingQuiet(base, 6001), false, "older than 5 s is rejected");
  for (const key of ["ownerSpeaking", "playbackActive", "replyPending", "utteranceBeingSent", "toolRunning"]) {
    assert.equal(isSpeechTimingQuiet({ ...base, [key]: true }, 1000), false, `${key}=true blocks`);
  }
});

test("V13H VT2: no ready 20 s after socket open -> teardown error (fake timers); ready clears it", async () => {
  // Sub-case 1: no ready 20 s after socket open -> error teardown
  {
    const env = makeEnv();
    const states = [];
    const v = createVoice({
      doc: env.doc,
      win: env.win,
      wsUrl: "ws://x/mission/api/voice",
      assetsBase: "/mission/api/voice/assets",
      speechSynthesis: env.synth,
      WebSocket: env.FakeWebSocket,
      AudioContext: env.FakeAudioContext,
      now: env.clock.now,
      setTimeout: env.clock.setTimeout,
      clearTimeout: env.clock.clearTimeout,
      onState: (s, reason) => states.push({ s, reason }),
    });
    await v.start();
    const ws = env.sockets[0];
    // Time before socket open does not count toward the 20 s handshake timeout
    env.clock.advance(5000);
    ws.emit("open", {});

    env.clock.advance(19_999);
    assert.notEqual(v.state, "error", "not errored before 20 s from socket open");
    assert.equal(ws.readyState, 1, "socket still open at 19,999 ms");

    env.clock.advance(1);
    assert.equal(v.state, "error");
    assert.deepEqual(states.at(-1), { s: "error", reason: "Voice did not start on this machine. Try again." });
    assert.equal(ws.readyState, 3);
    assert.equal(ws.sent.some((f) => f.t === "bye"), true);
    v.stop();
  }

  // Sub-case 2: ready clears the 20 s timer
  {
    const env = makeEnv();
    const states = [];
    const v = createVoice({
      doc: env.doc,
      win: env.win,
      wsUrl: "ws://x/mission/api/voice",
      assetsBase: "/mission/api/voice/assets",
      speechSynthesis: env.synth,
      WebSocket: env.FakeWebSocket,
      AudioContext: env.FakeAudioContext,
      now: env.clock.now,
      setTimeout: env.clock.setTimeout,
      clearTimeout: env.clock.clearTimeout,
      onState: (s, reason) => states.push({ s, reason }),
    });
    await v.start();
    const ws = env.sockets[0];
    ws.emit("open", {});
    env.clock.advance(10_000);
    ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });
    env.clock.advance(20_000);
    assert.equal(v.state, "listening");
    v.stop();
  }
});

test("V13I VT3: silent mic stream shows hint at 8 s; stream with signal shows none", async () => {
  function makeAnalyserAudioContext(sampleValue) {
    return class FakeAnalyserAudioContext {
      createMediaStreamSource() {
        return { connect() {}, disconnect() {} };
      }
      createAnalyser() {
        return {
          fftSize: 64,
          getFloatTimeDomainData(buf) {
            buf.fill(sampleValue);
          },
        };
      }
      close() {
        return Promise.resolve();
      }
    };
  }

  // Sub-case 1: silent stream (zeros) -> hint at 8 s, Talk stays on
  {
    const env = makeEnv();
    const errors = [];
    const v = createVoice({
      doc: env.doc,
      win: env.win,
      wsUrl: "ws://x/mission/api/voice",
      assetsBase: "/mission/api/voice/assets",
      speechSynthesis: env.synth,
      WebSocket: env.FakeWebSocket,
      AudioContext: makeAnalyserAudioContext(0),
      now: env.clock.now,
      setTimeout: env.clock.setTimeout,
      clearTimeout: env.clock.clearTimeout,
      onError: (err) => errors.push(err),
    });
    await v.start();
    const ws = env.sockets[0];
    ws.emit("open", {});
    ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });

    env.clock.advance(7_999);
    assert.equal(errors.length, 0, "no hint before 8 s");

    env.clock.advance(1);
    assert.equal(errors.length, 1, "hint shown at 8 s");
    assert.equal(errors[0].message, "No sound from the microphone. Check the input device.");
    assert.equal(v.state, "listening", "Talk stays on");
    v.stop();
  }

  // Sub-case 2: stream with signal -> no hint
  {
    const env = makeEnv();
    const errors = [];
    const v = createVoice({
      doc: env.doc,
      win: env.win,
      wsUrl: "ws://x/mission/api/voice",
      assetsBase: "/mission/api/voice/assets",
      speechSynthesis: env.synth,
      WebSocket: env.FakeWebSocket,
      AudioContext: makeAnalyserAudioContext(0.1),
      now: env.clock.now,
      setTimeout: env.clock.setTimeout,
      clearTimeout: env.clock.clearTimeout,
      onError: (err) => errors.push(err),
    });
    await v.start();
    const ws = env.sockets[0];
    ws.emit("open", {});
    ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });

    env.clock.advance(10_000);
    assert.equal(errors.length, 0, "no hint when mic has signal");
    v.stop();
  }
});
