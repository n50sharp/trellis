// Talk echo guard: the agent's own spoken reply, picked up by the mic, must not be posted as the owner's message.
import assert from "node:assert/strict";
import test from "node:test";
import { createVoice } from "./voice.mjs";
import { tick } from "./test-kit.mjs";

const S1 = "The mission is running on two machines.";
const S2 = "The last step finished at three fifteen, and the report is saved in the shared folder.";
const S3 = "Do you want me to start the next card now?";
const ALL = [S1, S2, S3];
const REPLY = ALL.join(" ");
const OWNER = "Wait, stop. check E it 01 machine first, please.";
const TAIL = "Do you want me to start the next card now.";

// real Ryzen STT transcripts of the reply above, heard back through the speakers
const ECHOES = [
  "P mission is running on two machines. The last step finished at 3,15, and the report is saved in the shared folder. Do you want to me start the next card now.",
  "The mission is running on two machines. The last step finished at 3,15, and the report is saved in the shared folder. Do you want me to start the next card now.",
  "The me is running on two machines. The last step finished at 315, and the report is saved in the shared folder. Do you want me to start the next card now.",
  "The mission is running on two machines. The last step finished at 315, and the report is saved in the shareholder. Do you want me to start the next card now.",
  "The mission is running on two machines. The last step finished a 35 and the report save in a shared folder. Do you want me to start the next card now.",
  "The mission is running on two machines. The last step finished at 3,15, and the report is saved in the shared folder. Do you want me to start the next card now.",
  "The is running.",
];

function makeEnv() {
  const win = {
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ enabled: true, stop() {} }] }) } },
    vad: null,
  };
  const env = {};
  const doc = {
    head: {
      appendChild: (el) => {
        win.vad = {
          MicVAD: {
            new: async (opts) => {
              env.vadOpts = opts;
              return { start() {}, pause() {}, destroy() {}, setOptions() {} };
            },
          },
        };
        el.onload?.();
      },
    },
    createElement: () => ({ setAttribute() {}, getAttribute: () => null, appendChild() {} }),
    querySelectorAll: () => [],
    querySelector: () => null,
  };
  const sockets = [];
  class FakeWebSocket {
    constructor() { this.readyState = 1; this.sent = []; this.l = new Map(); sockets.push(this); }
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
    createBufferSource() { return { onended: null, connect() {}, disconnect() {}, start() {}, stop() {} }; }
  }
  const synth = { speak() {}, cancel() {}, getVoices: () => [] };
  Object.assign(env, { win, doc, sockets, synth, FakeWebSocket, FakeAudioContext, vadOpts: null });
  return env;
}

const T0 = 1_000_000;

async function boot() {
  const env = makeEnv();
  const clock = { t: T0 };
  const transcripts = [];
  const v = createVoice({
    doc: env.doc,
    win: env.win,
    wsUrl: "ws://x/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    speechSynthesis: env.synth,
    WebSocket: env.FakeWebSocket,
    AudioContext: env.FakeAudioContext,
    now: () => clock.t,
    onTranscript: (t) => transcripts.push(t),
  });
  await v.start();
  const ws = env.sockets[0];
  ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });
  return { env, v, ws, clock, transcripts };
}

function speak(env, text) {
  const u = { text, onend: () => {}, onerror: () => {} };
  env.synth.speak(u);
  return u;
}

function start(env, text) {
  const u = speak(env, text);
  u.onstart?.({ type: "start" });
  return u;
}

const end = (u) => u.onend({ type: "end" });

// sentences played back to back, the last one ending at `endAt`
function playAll(env, clock, endAt) {
  clock.t = endAt - ALL.length * 2000;
  for (const s of ALL) {
    const u = start(env, s);
    clock.t += 2000;
    end(u);
  }
}

function finish(env, ws, text) {
  env.vadOpts.onSpeechEnd(new Float32Array(1600));
  const utt = ws.sent.filter((f) => f.t === "utt").at(-1);
  assert.ok(utt, "an utt frame was sent");
  ws.emit("message", { data: JSON.stringify({ t: "text", id: utt.id, text, lang: "en", ms: 5 }) });
}

function capture(env, ws, text) {
  env.vadOpts.onSpeechStart();
  finish(env, ws, text);
}

function talkOver(env) {
  env.vadOpts.onSpeechStart();
  for (let i = 0; i < 8; i++) env.vadOpts.onFrameProcessed({ isSpeech: 0.9, notSpeech: 0.1 }, new Float32Array(512));
}

// A
ECHOES.forEach((heard, i) => {
  test(`isTtsEcho recognises Ryzen echo transcript ${i + 1}`, async () => {
    const { isTtsEcho } = await import("./voice-echo.mjs");
    assert.equal(isTtsEcho(heard, i === 6 ? S1 : REPLY), true);
  });
});

// B
test("isTtsEcho is false for a real interruption against the whole reply", async () => {
  const { isTtsEcho } = await import("./voice-echo.mjs");
  assert.equal(isTtsEcho(OWNER, REPLY), false);
  assert.equal(isTtsEcho(OWNER, S1), false);
});

test("isTtsEcho is false for a transcript under 10 characters", async () => {
  const { isTtsEcho } = await import("./voice-echo.mjs");
  assert.equal(isTtsEcho("Car now.", REPLY), false);
  assert.equal(isTtsEcho("Car now.", S1), false);
});

test("isTtsEcho is false for an empty transcript or empty spoken text", async () => {
  const { isTtsEcho } = await import("./voice-echo.mjs");
  assert.equal(isTtsEcho("", REPLY), false);
  assert.equal(isTtsEcho(TAIL, ""), false);
});

// C
ECHOES.forEach((heard, i) => {
  test(`Talk drops barged-in echo transcript ${i + 1} and clears the interruption note`, async () => {
    const { env, v, ws, clock, transcripts } = await boot();
    try {
      v.onReply(REPLY);
      if (i === 6) {
        start(env, S1);
      } else {
        const u1 = start(env, S1);
        clock.t += 1000;
        end(u1);
        const u2 = start(env, S2);
        clock.t += 1000;
        end(u2);
        start(env, S3);
      }
      clock.t += 500;
      talkOver(env);
      finish(env, ws, heard);
      assert.deepEqual(transcripts, []);
      assert.equal(v.state, "listening");
      assert.equal(v.beforeSend("x"), "x");
    } finally {
      v.stop();
    }
  });
});

// D
test("Talk delivers a real interruption with the note of what was heard", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    v.onReply(REPLY);
    const u1 = start(env, S1);
    clock.t += 1000;
    end(u1);
    start(env, S2);
    clock.t += 500;
    talkOver(env);
    finish(env, ws, OWNER);
    assert.deepEqual(transcripts, [OWNER]);
    assert.equal(v.beforeSend(OWNER), `[I interrupted your last answer after: "${S1}"]\n${OWNER}`);
  } finally {
    v.stop();
  }
});

// E
test("Talk drops a short capture that starts right after the reply finished playing", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    playAll(env, clock, T0);
    clock.t = T0 + 700;
    capture(env, ws, "Car now.");
    assert.deepEqual(transcripts, []);
    assert.equal(v.state, "listening");
    assert.equal(v.beforeSend("x"), "x");
  } finally {
    v.stop();
  }
});

// F: one or two words, or under 12 characters, starting within 2000 ms after playback is echo, whatever it says
for (const [name, gap, heard, delivered] of [
  ["drops a short capture that starts exactly 2000 ms after playback", 2000, "Car now.", false],
  ["delivers a short capture that starts one millisecond after the 2000 ms window", 2001, "Go ahead.", true],
  ["drops the reply's tail heard as \"Car now.\" one millisecond after the 2000 ms window", 2001, "Car now.", false],
  ["drops the reply's tail heard as \"For now.\" 2591 ms after playback", 2591, "For now.", false],
  ["drops the reply's tail heard as \"Cardill.\" 3360 ms after playback", 3360, "Cardill.", false],
  ["keeps a late one-word owner answer \"Yes.\" posted 2591 ms after playback", 2591, "Yes.", true],
  ["keeps a late one-word owner answer \"Yes.\" posted 3360 ms after playback", 3360, "Yes.", true],
  ["keeps a late one-word owner answer \"No.\" posted 2591 ms after playback", 2591, "No.", true],
  ["keeps a late two-word owner answer \"Not now.\" posted 2591 ms after playback", 2591, "Not now.", true],
  ["keeps a late four-word owner answer \"Stop, check the logs\" posted 2591 ms after playback", 2591, "Stop, check the logs", true],
  ["keeps a late one-word owner answer \"Cardill.\" posted 4001 ms after playback, past the 4000 ms tail window", 4001, "Cardill.", true],
  ["drops a 7-character tail that starts 1200 ms after playback", 1200, "Cdinell", false],
  ["delivers the same 7-character tail when it starts 2500 ms after playback", 2500, "Cdinell", true],
  ["delivers a four-word interruption that starts 1200 ms after playback", 1200, "Stop, check the logs", true],
  ["drops two unrelated words of 12+ characters that start 1200 ms after playback", 1200, "Wonderful elephants", false],
  ["delivers a Chinese sentence of 12+ characters and no spaces that starts 1200 ms after playback", 1200, "请帮我检查一下部署的日志然后告诉我结果", true],
]) {
  test(`Talk ${name}`, async () => {
    const { env, v, ws, clock, transcripts } = await boot();
    try {
      playAll(env, clock, T0);
      clock.t = T0 + gap;
      capture(env, ws, heard);
      assert.deepEqual(transcripts, delivered ? [heard] : []);
      if (!delivered) {
        assert.equal(v.state, "listening");
        assert.equal(v.beforeSend("x"), "x");
      }
    } finally {
      v.stop();
    }
  });
}

// G
test("Talk drops an echo of the last sentence that starts two seconds after playback", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    playAll(env, clock, T0);
    clock.t = T0 + 2000;
    capture(env, ws, TAIL);
    assert.deepEqual(transcripts, []);
    assert.equal(v.state, "listening");
    assert.equal(v.beforeSend("x"), "x");
  } finally {
    v.stop();
  }
});

// H
test("Talk delivers the same words when the owner says them four seconds after playback", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    playAll(env, clock, T0);
    clock.t = T0 + 4000;
    capture(env, ws, TAIL);
    assert.deepEqual(transcripts, [TAIL]);
  } finally {
    v.stop();
  }
});

// I
test("Talk suppresses nothing for an utterance that never started playing", async () => {
  const { env, v, ws, transcripts } = await boot();
  try {
    const u = speak(env, S3);
    end(u);
    capture(env, ws, TAIL);
    assert.deepEqual(transcripts, [TAIL]);
  } finally {
    v.stop();
  }
});

// J
test("Talk delivers a short capture when nothing was spoken at all", async () => {
  const { env, v, ws, transcripts } = await boot();
  try {
    capture(env, ws, "Car now.");
    assert.deepEqual(transcripts, ["Car now."]);
  } finally {
    v.stop();
  }
});

// K
test("Talk does not hold an echo transcript for delivery while the agent is busy", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    v.onReply(REPLY);
    v.onAgentBusy(true);
    const u1 = start(env, S1);
    clock.t += 1000;
    end(u1);
    const u2 = start(env, S2);
    clock.t += 1000;
    end(u2);
    start(env, S3);
    clock.t += 500;
    talkOver(env);
    finish(env, ws, ECHOES[1]);
    v.onAgentBusy(false);
    await tick();
    assert.deepEqual(transcripts, []);
  } finally {
    v.stop();
  }
});

// L
test("Talk closes the audible span at a barge-in cut", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    v.onReply(REPLY);
    clock.t = T0 - 1000;
    start(env, S3);
    clock.t = T0;
    talkOver(env);
    finish(env, ws, OWNER);
    clock.t = T0 + 4000;
    capture(env, ws, TAIL);
    assert.deepEqual(transcripts, [OWNER, TAIL]);
  } finally {
    v.stop();
  }
});

// M
test("Talk closes the audible span of a sentence whose end event never comes", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    start(env, S3);
    clock.t = T0 + 31000;
    capture(env, ws, "Something completely unrelated to all of that.");
    clock.t = T0 + 40000;
    capture(env, ws, TAIL);
    assert.deepEqual(transcripts, ["Something completely unrelated to all of that.", TAIL]);
  } finally {
    v.stop();
  }
});

// The page queues every sentence at once; only the first has started when the barge-in cuts the reply.
function cutInFirstSentence(env, clock) {
  const u1 = speak(env, S1);
  speak(env, S2);
  speak(env, S3);
  u1.onstart?.({ type: "start" });
  clock.t += 500;
  talkOver(env);
}

// N
test("Talk drops the whole reply heard back when the barge-in cut it during the first sentence", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    v.onReply(REPLY);
    cutInFirstSentence(env, clock);
    finish(env, ws, ECHOES[1]);
    assert.deepEqual(transcripts, []);
    assert.equal(v.state, "listening");
    assert.equal(v.beforeSend("x"), "x");
  } finally {
    v.stop();
  }
});

// O
test("Talk delivers a short real interruption while the rest of the reply is still queued", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    v.onReply(REPLY);
    cutInFirstSentence(env, clock);
    finish(env, ws, OWNER);
    assert.deepEqual(transcripts, [OWNER]);
  } finally {
    v.stop();
  }
});

// P: a barge-in while the reply's last sentence is playing
function talkOverLastSentence(env, v, clock) {
  let cancels = 0;
  env.synth.cancel = () => { cancels += 1; };
  v.onReply(REPLY);
  const u1 = start(env, S1);
  clock.t += 1000;
  end(u1);
  const u2 = start(env, S2);
  clock.t += 1000;
  end(u2);
  start(env, S3);
  clock.t += 500;
  talkOver(env);
  return () => cancels;
}

test("Talk neither cuts nor posts the reply's tail heard while the last sentence plays", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    const cancels = talkOverLastSentence(env, v, clock);
    finish(env, ws, "Card now.");
    assert.deepEqual(transcripts, []);
    assert.equal(cancels(), 0);
    assert.equal(v.beforeSend("x"), "x");
  } finally {
    v.stop();
  }
});

test("Talk cuts and posts a real interruption of the last sentence, with the interruption note", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    const cancels = talkOverLastSentence(env, v, clock);
    finish(env, ws, OWNER);
    assert.deepEqual(transcripts, [OWNER]);
    assert.ok(cancels() >= 1);
    assert.ok(v.beforeSend(OWNER).startsWith("[I interrupted your last answer"));
  } finally {
    v.stop();
  }
});

test("Talk cuts and posts a one-word \"Stop.\" over the last sentence", async () => {
  const { env, v, ws, clock, transcripts } = await boot();
  try {
    const cancels = talkOverLastSentence(env, v, clock);
    finish(env, ws, "Stop.");
    assert.deepEqual(transcripts, ["Stop."]);
    assert.ok(cancels() >= 1);
  } finally {
    v.stop();
  }
});
