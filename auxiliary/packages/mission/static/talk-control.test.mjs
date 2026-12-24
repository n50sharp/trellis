// Shared talk-control unit tests (v13q).
import assert from "node:assert/strict";
import test from "node:test";
import { createTalk } from "./talk-control.mjs";
import { createVoice } from "./voice.mjs";
import { tick } from "./test-kit.mjs";

const S1 = "The mission is running on two machines.";
const S2 = "The last step finished at three fifteen, and the report is saved in the shared folder.";
const S3 = "Do you want me to start the next card now?";
const REPLY = [S1, S2, S3].join(" ");
const ECHO = "The mission is running on two machines. The last step finished at 3,15, and the report is saved in the shared folder. Do you want to me start the next card now.";
const OWNER = "Wait, stop. check E it 01 machine first, please.";

function makeFakeSynth(voices = [{ lang: "en-US", name: "English", default: true }]) {
  const spoken = [];
  let cancelled = 0;
  const synth = {
    getVoices: () => voices,
    speak(u) {
      spoken.push(u);
    },
    cancel() {
      cancelled += 1;
    },
  };
  class Utterance {
    constructor(text) {
      this.text = text;
      this.lang = "";
      this.voice = null;
      this.onstart = null;
      this.onend = null;
      this.onerror = null;
    }
  }
  return {
    synth,
    Utterance,
    spoken,
    get cancelled() {
      return cancelled;
    },
  };
}

function makeFakeVoiceFactory() {
  let capturedOpts = null;
  let createCalls = 0;
  let startCalls = 0;
  let stopCalls = 0;
  const muteCalls = [];
  const replyCalls = [];
  const fakeCreateVoice = (vOpts) => {
    createCalls += 1;
    capturedOpts = vOpts;
    return {
      start: async () => {
        startCalls += 1;
      },
      stop: () => {
        stopCalls += 1;
      },
      mute: (on) => {
        muteCalls.push(Boolean(on));
        vOpts.onState?.(on ? "muted" : "listening");
      },
      say: () => [],
      interrupt: () => {},
      onReply: (text) => {
        replyCalls.push(text);
      },
      beforeSend: (text) => text,
      onAgentBusy: () => {},
      onToolStatus: () => {},
      onAnnouncement: () => {},
    };
  };
  return {
    createVoice: fakeCreateVoice,
    get opts() {
      return capturedOpts;
    },
    get createCalls() {
      return createCalls;
    },
    get startCalls() {
      return startCalls;
    },
    get stopCalls() {
      return stopCalls;
    },
    muteCalls,
    replyCalls,
  };
}

function makeVoiceEnv() {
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
    constructor() {
      this.readyState = 1;
      this.sent = [];
      this.l = new Map();
      sockets.push(this);
    }
    addEventListener(ev, fn) {
      this.l.set(ev, [...(this.l.get(ev) || []), fn]);
    }
    emit(ev, data) {
      for (const fn of this.l.get(ev) || []) fn(data);
    }
    send(d) {
      this.sent.push(JSON.parse(d));
    }
    close() {
      this.readyState = 3;
    }
  }
  class FakeAudioContext {
    constructor() {
      this.sampleRate = 24000;
      this.currentTime = 0;
      this.state = "running";
      this.destination = {};
    }
    resume() {
      return Promise.resolve();
    }
    close() {
      return Promise.resolve();
    }
    createBuffer(_c, len, rate) {
      const b = new Float32Array(len);
      return { duration: len / rate, getChannelData: () => b };
    }
    createBufferSource() {
      return { onended: null, connect() {}, disconnect() {}, start() {}, stop() {} };
    }
  }
  const { synth, Utterance, spoken } = makeFakeSynth();
  Object.assign(env, { win, doc, sockets, synth, Utterance, spoken, FakeWebSocket, FakeAudioContext, vadOpts: null });
  return env;
}

test("state label mapping emits expected UI snapshots for every voice state", async () => {
  const rig = makeFakeVoiceFactory();
  const uiEvents = [];
  const talk = createTalk({
    createVoice: rig.createVoice,
    onUi: (ui) => uiEvents.push(ui),
  });
  try {
    await talk.start();
    assert.deepEqual(uiEvents.at(-1), {
      state: "starting",
      text: "Starting voice...",
      error: false,
      talking: true,
      muted: false,
    });

    rig.opts.onState("listening");
    assert.deepEqual(uiEvents.at(-1), {
      state: "listening",
      text: "Listening",
      error: false,
      talking: true,
      muted: false,
    });

    rig.opts.onState("hearing you");
    assert.deepEqual(uiEvents.at(-1), {
      state: "hearing you",
      text: "Hearing you",
      error: false,
      talking: true,
      muted: false,
    });

    rig.opts.onState("thinking");
    assert.deepEqual(uiEvents.at(-1), {
      state: "thinking",
      text: "Thinking",
      error: false,
      talking: true,
      muted: false,
    });

    rig.opts.onState("speaking");
    assert.deepEqual(uiEvents.at(-1), {
      state: "speaking",
      text: "Speaking",
      error: false,
      talking: true,
      muted: false,
    });

    rig.opts.onState("muted");
    assert.deepEqual(uiEvents.at(-1), {
      state: "muted",
      text: "Muted",
      error: false,
      talking: true,
      muted: true,
    });

    rig.opts.onState("off");
    assert.deepEqual(uiEvents.at(-1), {
      state: "off",
      text: "",
      error: false,
      talking: false,
      muted: false,
    });

    await talk.start();
    rig.opts.onState("error", "Voice did not start on this machine. Try again.");
    assert.deepEqual(uiEvents.at(-1), {
      state: "error",
      text: "Voice did not start on this machine. Try again.",
      error: true,
      talking: false,
      muted: false,
    });
  } finally {
    talk.close();
  }
});

test("E_BUSY shows friendly busy message even after onState('error', ...) stopped talking", async () => {
  const rig = makeFakeVoiceFactory();
  const uiEvents = [];
  const talk = createTalk({
    createVoice: rig.createVoice,
    onUi: (ui) => uiEvents.push(ui),
  });
  try {
    await talk.start();
    rig.opts.onState("error", "Voice is busy right now. Try again in a moment.");
    rig.opts.onError({ t: "error", code: "E_BUSY", message: "Voice is busy right now. Try again in a moment." });

    assert.deepEqual(uiEvents.at(-1), {
      state: "error",
      text: "Voice is busy: Talk is on in another Kheira window. Stop it there, then try again.",
      error: true,
      talking: false,
      muted: false,
    });
  } finally {
    talk.close();
  }
});

test("beforeStart gates whether createVoice is called and updates talking state", async () => {
  const blockedRig = makeFakeVoiceFactory();
  const blockedTalk = createTalk({
    beforeStart: async () => false,
    createVoice: blockedRig.createVoice,
  });
  try {
    await blockedTalk.start();
    assert.equal(blockedRig.createCalls, 0);
    assert.equal(blockedTalk.talking, false);
  } finally {
    blockedTalk.close();
  }

  const allowedRig = makeFakeVoiceFactory();
  const allowedTalk = createTalk({
    beforeStart: async () => true,
    createVoice: allowedRig.createVoice,
  });
  try {
    await allowedTalk.start();
    assert.equal(allowedRig.createCalls, 1);
    assert.equal(allowedTalk.talking, true);
  } finally {
    allowedTalk.close();
  }
});

test("synth identity is preserved and speakReply speaks sentences until both end", async () => {
  const rig = makeFakeVoiceFactory();
  const { synth, Utterance, spoken } = makeFakeSynth();
  const uiEvents = [];
  const talk = createTalk({
    synth,
    Utterance,
    createVoice: rig.createVoice,
    onUi: (ui) => uiEvents.push(ui),
  });
  try {
    await talk.start();
    assert.equal(rig.opts.speechSynthesis, synth);
    assert.equal(rig.opts.SpeechSynthesisUtterance, Utterance);

    rig.opts.onState("listening");
    talk.speakReply("First. Second.");

    assert.equal(spoken.length, 2);
    assert.equal(spoken[0].text, "First.");
    assert.equal(spoken[1].text, "Second.");
    assert.ok(spoken[0] instanceof Utterance);
    assert.ok(spoken[1] instanceof Utterance);
    assert.deepEqual(uiEvents.at(-1), {
      state: "speaking",
      text: "Speaking",
      error: false,
      talking: true,
      muted: false,
    });

    spoken[0].onend?.();
    assert.equal(uiEvents.at(-1).state, "speaking");

    spoken[1].onend?.();
    assert.deepEqual(uiEvents.at(-1), {
      state: "listening",
      text: "Listening",
      error: false,
      talking: true,
      muted: false,
    });
  } finally {
    talk.close();
  }
});

test("toggle, mute, loadStatus, and close manage talk lifecycle", async () => {
  const rig = makeFakeVoiceFactory();
  const uiEvents = [];
  let statusPayload = { available: true, stt: true, tts: false, langs: ["en", "zh"] };
  const talk = createTalk({
    createVoice: rig.createVoice,
    fetchStatus: async () => statusPayload,
    onUi: (ui) => uiEvents.push(ui),
  });
  try {
    assert.deepEqual(await talk.loadStatus(), { available: true, reason: "" });
    statusPayload = { available: false, reason: "Voice engine unavailable" };
    assert.deepEqual(await talk.loadStatus(), { available: false, reason: "Voice engine unavailable" });

    assert.equal(talk.talking, false);
    await talk.toggle();
    assert.equal(talk.talking, true);
    assert.equal(rig.startCalls, 1);

    rig.opts.onState("listening");
    talk.mute();
    assert.deepEqual(rig.muteCalls, [true]);
    assert.equal(uiEvents.at(-1).muted, true);
    assert.equal(uiEvents.at(-1).text, "Muted");

    talk.mute();
    assert.deepEqual(rig.muteCalls, [true, false]);
    assert.equal(uiEvents.at(-1).muted, false);
    assert.equal(uiEvents.at(-1).text, "Listening");

    await talk.toggle();
    assert.equal(talk.talking, false);
    assert.equal(rig.stopCalls, 1);
    assert.equal(uiEvents.at(-1).state, "off");

    await talk.start();
    assert.equal(talk.talking, true);
    talk.close();
    assert.equal(talk.talking, false);
    assert.equal(rig.stopCalls, 2);
  } finally {
    talk.close();
  }
});

test("echo guard integration drops barged-in echo transcript", async () => {
  const env = makeVoiceEnv();
  const clock = { t: 1_000_000 };
  const submitted = [];
  const talk = createTalk({
    voiceOpts: {
      doc: env.doc,
      win: env.win,
      wsUrl: "ws://x/mission/api/voice",
      assetsBase: "/mission/api/voice/assets",
      WebSocket: env.FakeWebSocket,
      AudioContext: env.FakeAudioContext,
      now: () => clock.t,
    },
    createVoice,
    synth: env.synth,
    Utterance: env.Utterance,
    submit: (text) => {
      submitted.push(text);
    },
  });
  try {
    await talk.start();
    const ws = env.sockets[0];
    ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });

    talk.onReply(REPLY);
    talk.speakReply(REPLY);
    assert.equal(env.spoken.length, 3);
    const [u1] = env.spoken;
    u1.onstart?.({ type: "start" });
    clock.t += 500;

    env.vadOpts.onSpeechStart();
    for (let i = 0; i < 8; i++) {
      env.vadOpts.onFrameProcessed({ isSpeech: 0.9, notSpeech: 0.1 }, new Float32Array(512));
    }
    env.vadOpts.onSpeechEnd(new Float32Array(1600));
    const utt = ws.sent.filter((f) => f.t === "utt").at(-1);
    assert.ok(utt, "an utt frame was sent");
    ws.emit("message", { data: JSON.stringify({ t: "text", id: utt.id, text: ECHO, lang: "en", ms: 5 }) });
    await tick();

    assert.equal(submitted.length, 0);
  } finally {
    talk.close();
  }
});

test("echo guard integration delivers real owner interruption with heard context", async () => {
  const env = makeVoiceEnv();
  const clock = { t: 1_000_000 };
  const submitted = [];
  const talk = createTalk({
    voiceOpts: {
      doc: env.doc,
      win: env.win,
      wsUrl: "ws://x/mission/api/voice",
      assetsBase: "/mission/api/voice/assets",
      WebSocket: env.FakeWebSocket,
      AudioContext: env.FakeAudioContext,
      now: () => clock.t,
    },
    createVoice,
    synth: env.synth,
    Utterance: env.Utterance,
    submit: (text) => {
      submitted.push(text);
    },
  });
  try {
    await talk.start();
    const ws = env.sockets[0];
    ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });

    talk.onReply(REPLY);
    talk.speakReply(REPLY);
    assert.equal(env.spoken.length, 3);
    const [u1, u2] = env.spoken;
    u1.onstart?.({ type: "start" });
    clock.t += 1000;
    u1.onend({ type: "end" });
    u2.onstart?.({ type: "start" });
    clock.t += 500;

    env.vadOpts.onSpeechStart();
    for (let i = 0; i < 8; i++) {
      env.vadOpts.onFrameProcessed({ isSpeech: 0.9, notSpeech: 0.1 }, new Float32Array(512));
    }
    env.vadOpts.onSpeechEnd(new Float32Array(1600));
    const utt = ws.sent.filter((f) => f.t === "utt").at(-1);
    assert.ok(utt, "an utt frame was sent");
    ws.emit("message", { data: JSON.stringify({ t: "text", id: utt.id, text: OWNER, lang: "en", ms: 5 }) });
    await tick();

    assert.deepEqual(submitted, [
      `[I interrupted your last answer after: "The mission is running on two machines."]\n${OWNER}`,
    ]);
  } finally {
    talk.close();
  }
});
