// R77 talk-over tests: speaking stops the agent's voice at once and the agent is told what was heard.
import assert from "node:assert/strict";
import test from "node:test";
import { createVoice } from "./voice.mjs";

const tick = () => new Promise((r) => setTimeout(r, 0));

function makeEnv({ withSetOptions = true, withAgentCards = false } = {}) {
  const log = [];
  const win = {
    navigator: { mediaDevices: { getUserMedia: async () => ({ getTracks: () => [{ enabled: true, stop() {} }] }) } },
    vad: null,
  };
  const bubbles = [];
  const doc = {
    head: {
      appendChild: (el) => {
        win.vad = {
          MicVAD: {
            new: async (opts) => {
              env.vadOpts = opts;
              const inst = {
                optionCalls: [],
                start() {},
                pause() {},
                destroy() {},
              };
              if (withSetOptions) inst.setOptions = (o) => { inst.optionCalls.push(o); log.push(`opts:${o.positiveSpeechThreshold}/${o.minSpeechMs}`); };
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
    querySelectorAll: (sel) => (sel === ".assist-msg-agent" ? bubbles : []),
    querySelector: (sel) => (sel === ".assist-log" ? logEl : null),
  };
  // the panel's log: a redraw replaces every bubble (assist-panel.mjs draw -> log.replaceChildren)
  const observers = [];
  const logEl = {
    replaceChildren(...nodes) {
      bubbles.splice(0, bubbles.length, ...nodes);
      for (const o of observers) queueMicrotask(() => o.cb([{ type: "childList" }]));
    },
  };
  win.MutationObserver = class {
    constructor(cb) { this.cb = cb; }
    observe() { observers.push(this); }
    disconnect() { const i = observers.indexOf(this); if (i >= 0) observers.splice(i, 1); }
  };
  win.localStorage = (() => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; })();

  const sockets = [];
  class FakeWebSocket {
    constructor(url, proto) {
      this.url = url; this.proto = proto; this.readyState = 1; this.sent = []; this.l = new Map();
      sockets.push(this);
    }
    addEventListener(ev, fn) { this.l.set(ev, [...(this.l.get(ev) || []), fn]); }
    emit(ev, data) { for (const fn of this.l.get(ev) || []) fn(data); }
    send(d) { const f = JSON.parse(d); this.sent.push(f); log.push(`ws:${f.t}`); }
    close() { this.readyState = 3; }
  }
  const sources = [];
  class FakeAudioContext {
    constructor() { this.sampleRate = 24000; this.currentTime = 0; this.state = "running"; this.destination = {}; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    createBuffer(_c, len, rate) { const b = new Float32Array(len); return { duration: len / rate, getChannelData: () => b }; }
    createBufferSource() {
      const s = { onended: null, stopped: false, connect() {}, disconnect() {}, start() {}, stop() { s.stopped = true; log.push("player.stop"); } };
      sources.push(s);
      return s;
    }
  }

  // fake browser speechSynthesis (Web Speech API): no events fire on cancel unless asked
  const synth = {
    spoken: [],
    cancels: 0,
    speak(u) { synth.spoken.push(u); },
    cancel() { synth.cancels += 1; log.push("synth.cancel"); },
    getVoices: () => [],
  };

  const env = { win, doc, logEl, observers, sockets, sources, synth, log, bubbles, FakeWebSocket, FakeAudioContext, vad: null, vadOpts: null };
  return env;
}

async function boot(env, extra = {}) {
  const transcripts = [];
  const states = [];
  const interrupted = [];
  const v = createVoice({
    doc: env.doc,
    win: env.win,
    wsUrl: "ws://x/mission/api/voice",
    assetsBase: "/mission/api/voice/assets",
    speechSynthesis: env.synth,
    WebSocket: env.FakeWebSocket,
    AudioContext: env.FakeAudioContext,
    onTranscript: (t) => transcripts.push(t),
    onState: (s) => { states.push(s); env.log.push(`state:${s}`); },
    onInterrupted: (info) => interrupted.push(info),
    ...extra,
  });
  await v.start();
  const ws = env.sockets[0];
  ws.emit("message", { data: JSON.stringify({ t: "ready", stt: true, tts: false, langs: ["en", "zh"] }) });
  return { v, ws, transcripts, states, interrupted };
}

// a real talk-over: the detector's speech start, then 8 loud frames (8 x 32 ms = 256 ms >= 250 ms)
function talkOver(env) {
  env.vadOpts.onSpeechStart();
  for (let i = 0; i < 8; i++) env.vadOpts.onFrameProcessed({ isSpeech: 0.9, notSpeech: 0.1 }, new Float32Array(512));
}

function pcm(ws, id, last = false) {
  ws.emit("message", { data: JSON.stringify({ t: "pcm", id, seq: 0, rate: 24000, pcm16: "AAAAAAAA", last }) });
}

// the panel speaks one sentence at a time with its own onend/onerror handlers
function panelSpeak(env, sentences) {
  const ended = [];
  const failed = [];
  for (const text of sentences) {
    const u = { text, onend: () => ended.push(text), onerror: () => failed.push(text) };
    env.synth.speak(u);
  }
  return { ended, failed, utterances: [...env.synth.spoken] };
}

test("barge-in: VAD speech start while the player is speaking stops it in the same tick, then sends interrupt, then listening", async () => {
  const env = makeEnv();
  const { v, ws, states } = await boot(env);
  pcm(ws, "say_1");
  assert.equal(v.state, "speaking");
  assert.equal(env.sources.length, 1);
  env.log.length = 0;

  talkOver(env); // no await: everything below must already be done
  assert.equal(env.sources[0].stopped, true, "player stopped synchronously");
  assert.deepEqual(env.log.filter((e) => /^(player\.stop|ws:|state:)/.test(e)), ["player.stop", "ws:interrupt", "state:listening"]);
  assert.equal(v.state, "listening");
  assert.equal(states.at(-1), "listening");
  // a late chunk of the interrupted sentence is ignored
  pcm(ws, "say_1");
  assert.equal(env.sources.length, 1);
});

test("barge-in: browser speechSynthesis is cancelled at once, interrupt frame sent, and no cancel frame or call exists", async () => {
  const env = makeEnv();
  const { v, ws } = await boot(env);
  const { ended, failed } = panelSpeak(env, ["First sentence.", "Second sentence."]);
  env.log.length = 0;

  talkOver(env);
  assert.equal(env.synth.cancels, 1);
  assert.equal(env.log[0], "synth.cancel");
  assert.ok(ws.sent.some((f) => f.t === "interrupt"));
  // the panel's own counters drain even if the browser fires nothing on cancel
  assert.deepEqual(failed, ["First sentence.", "Second sentence."]);
  assert.deepEqual(ended, []);
  // speech never cancels a running agent turn: no cancel frame, no cancel method
  assert.ok(ws.sent.every((f) => ["hello", "interrupt", "utt", "say", "bye"].includes(f.t)));
  assert.equal(typeof v.cancel, "undefined");
  assert.equal(typeof v.cancelTurn, "undefined");
});

test("waiting utterance: heard while the agent is busy, sent when it is free; a newer one replaces it", async () => {
  const env = makeEnv();
  const { v, ws, transcripts } = await boot(env);
  const say = (text) => ws.emit("message", { data: JSON.stringify({ t: "text", id: "utt_1", text, lang: "en", ms: 5 }) });

  say("free one");
  assert.deepEqual(transcripts, ["free one"], "sent straight away when the panel is free");

  v.onAgentBusy(true);
  say("first while busy");
  say("second while busy");
  assert.deepEqual(transcripts, ["free one"], "nothing sent while busy (no cancel, no dropped turn)");
  v.onAgentBusy(false);
  await tick();
  assert.deepEqual(transcripts, ["free one", "second while busy"], "only the newest waiting utterance is sent");
  v.onAgentBusy(false);
  assert.equal(transcripts.length, 2, "never sent twice");
  // an empty heard text is not held
  v.onAgentBusy(true);
  say("");
  assert.equal(transcripts.at(-1), "");
});

test("marker: the next spoken message starts with the last sentence that finished playing", async () => {
  const env = makeEnv();
  const bubble = env.doc.createElement("div");
  env.bubbles.push(bubble);
  const { v, interrupted } = await boot(env);
  v.onReply("First sentence. Second sentence. Third sentence.");
  const { utterances } = panelSpeak(env, ["First sentence.", "Second sentence.", "Third sentence."]);
  utterances[0].onend(); // the first one is heard in full, the second is cut off

  talkOver(env);
  assert.deepEqual(interrupted, [{ text: "First sentence. Second sentence. Third sentence.", heard: "First sentence." }]);
  assert.equal(bubble.children.at(-1)?.textContent, "(interrupted)");
  assert.equal(bubble.getAttribute("data-interrupted"), "1");

  assert.equal(v.beforeSend("what about costs?"), '[I interrupted your last answer after: "First sentence."]\nwhat about costs?');
  assert.equal(v.beforeSend("and then?"), "and then?", "the marker is added once");

  // a sentence that the browser reports as finished only after cancel does not count as heard
  v.onReply("Alpha. Beta.");
  const second = panelSpeak(env, ["Alpha.", "Beta."]);
  talkOver(env);
  second.utterances.at(-2).onend();
  assert.equal(v.beforeSend("hm"), "[I interrupted your last answer before I heard any of it]\nhm");
});

test("echo guard: threshold goes up while speaking and comes back after playback", async () => {
  const env = makeEnv();
  const { ws } = await boot(env);
  assert.equal(env.vadOpts.positiveSpeechThreshold, 0.5);
  env.log.length = 0;

  pcm(ws, "say_1");
  assert.deepEqual(env.vad.optionCalls.at(-1), { positiveSpeechThreshold: 0.8, negativeSpeechThreshold: 0.65, minSpeechMs: 250 });
  pcm(ws, "say_1", true); // more audio of the same sentence does not stack the change
  assert.equal(env.vad.optionCalls.length, 1);
  for (const s of env.sources) s.onended(); // playback ends by itself
  assert.deepEqual(env.vad.optionCalls.at(-1), { positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 150 });

  // browser voice: raised while its sentences play, restored when the last one ends
  const { utterances } = panelSpeak(env, ["One.", "Two."]);
  assert.equal(env.vad.optionCalls.at(-1).positiveSpeechThreshold, 0.8);
  utterances[0].onend();
  assert.equal(env.vad.optionCalls.at(-1).positiveSpeechThreshold, 0.8);
  utterances[1].onend();
  assert.equal(env.vad.optionCalls.at(-1).positiveSpeechThreshold, 0.5);

  // and after a barge-in
  panelSpeak(env, ["Again."]);
  talkOver(env);
  assert.equal(env.vad.optionCalls.at(-1).positiveSpeechThreshold, 0.5);
});

test("echo guard without VAD setOptions: 250 ms of loud speech is needed, the voice's own echo is not sent as a question", async () => {
  const env = makeEnv({ withSetOptions: false });
  const { ws } = await boot(env);
  pcm(ws, "say_1");
  const frame = (p) => env.vadOpts.onFrameProcessed({ isSpeech: p, notSpeech: 1 - p }, new Float32Array(512));

  env.vadOpts.onSpeechStart();
  assert.equal(env.sources[0].stopped, false, "a speech start alone does not interrupt while speaking");
  for (let i = 0; i < 7; i++) frame(0.9); // 7 x 32 ms = 224 ms
  assert.equal(env.sources[0].stopped, false);
  frame(0.6); // below 0.8 breaks the run
  for (let i = 0; i < 7; i++) frame(0.9);
  assert.equal(env.sources[0].stopped, false);
  frame(0.9); // 8 x 32 ms = 256 ms in a row
  assert.equal(env.sources[0].stopped, true);
  assert.ok(ws.sent.some((f) => f.t === "interrupt"));

  // pure echo that never reached 250 ms is dropped at speech end
  const env2 = makeEnv({ withSetOptions: false });
  const b2 = await boot(env2);
  pcm(b2.ws, "say_1");
  env2.vadOpts.onSpeechStart();
  env2.vadOpts.onSpeechEnd(new Float32Array(1600));
  assert.ok(!b2.ws.sent.some((f) => f.t === "utt"));
});

test("mute mic: no listening and no barge-in", async () => {
  const env = makeEnv();
  const { v, ws } = await boot(env);
  pcm(ws, "say_1");
  v.mute(true);
  env.log.length = 0;
  talkOver(env);
  assert.equal(env.sources[0].stopped, false);
  assert.ok(!ws.sent.some((f) => f.t === "interrupt"));
  assert.equal(env.synth.cancels, 0);
  env.vadOpts.onSpeechEnd(new Float32Array(1600));
  assert.ok(!ws.sent.some((f) => f.t === "utt"));
  assert.equal(v.beforeSend("hello"), "hello");
});

// what the panel draws for an agent reply: a bubble with its own text element
function agentBubble(env, text) {
  const textEl = { className: "assist-msg-text", textContent: text };
  const b = env.doc.createElement("div");
  b.className = "assist-msg assist-msg-agent";
  b.querySelector = (sel) => (sel === ".assist-msg-text" ? textEl : null);
  return b;
}

test("marker: the (interrupted) tag survives the panel redrawing its log", async () => {
  const env = makeEnv();
  env.bubbles.push(agentBubble(env, "First sentence. Second sentence."));
  const { v } = await boot(env);
  v.onReply("First sentence. Second sentence.");
  const { utterances } = panelSpeak(env, ["First sentence.", "Second sentence."]);
  utterances[0].onend();
  talkOver(env);
  assert.equal(env.bubbles[0].children.at(-1)?.textContent, "(interrupted)");

  // the owner's barged-in message is sent: the panel rebuilds every bubble from its messages array
  env.logEl.replaceChildren(agentBubble(env, "First sentence. Second sentence."), agentBubble(env, "Other answer."));
  await tick();
  assert.equal(env.bubbles[0].children.at(-1)?.textContent, "(interrupted)", "the rebuilt bubble is tagged again");
  assert.equal(env.bubbles[0].children.filter((c) => c.textContent === "(interrupted)").length, 1);
  assert.equal(env.bubbles[1].children.length, 0, "other answers stay untagged");

  // a second redraw keeps it once, not twice
  env.logEl.replaceChildren(agentBubble(env, "First sentence. Second sentence."), agentBubble(env, "Other answer."));
  await tick();
  assert.equal(env.bubbles[0].children.filter((c) => c.textContent === "(interrupted)").length, 1);
});

test("marker: an identical answer sent later is not tagged, only the one that was cut off", async () => {
  const env = makeEnv();
  env.bubbles.push(agentBubble(env, "Mid."), agentBubble(env, "Same."));
  const { v } = await boot(env);
  v.onReply("Same.");
  panelSpeak(env, ["Same."]);
  talkOver(env);
  env.logEl.replaceChildren(agentBubble(env, "Mid."), agentBubble(env, "Same."), agentBubble(env, "Same."));
  await tick();
  assert.equal(env.bubbles[1].children.at(-1)?.textContent, "(interrupted)");
  assert.equal(env.bubbles[2].children.length, 0);
});

test("marker: the tag is remembered across a page reload and the observer stops with the voice", async () => {
  const env = makeEnv();
  env.bubbles.push(agentBubble(env, "Long answer."));
  const first = await boot(env);
  first.v.onReply("Long answer.");
  panelSpeak(env, ["Long answer."]);
  talkOver(env);
  first.v.stop();
  assert.equal(env.observers.length, 0, "no observer left behind");

  // reload: history is redrawn from the server, a new voice session starts later
  env.sockets.length = 0;
  env.logEl.replaceChildren(agentBubble(env, "Long answer."));
  await boot(env);
  await tick();
  assert.equal(env.bubbles[0].children.at(-1)?.textContent, "(interrupted)");
});

test("echo guard with VAD setOptions (the shipped vad-web 0.0.31): a speech start alone or under 250 ms of loud frames does not stop the reply", async () => {
  const env = makeEnv(); // setOptions present: the real-browser path
  const { ws } = await boot(env);
  pcm(ws, "say_1");
  const frame = (p) => env.vadOpts.onFrameProcessed({ isSpeech: p, notSpeech: 1 - p }, new Float32Array(512));
  env.vadOpts.onSpeechStart(); // vad-web fires this on the first frame over the bar (~32 ms of echo)
  assert.equal(env.sources[0].stopped, false, "a speech start alone does not interrupt while speaking");
  for (let i = 0; i < 7; i++) frame(0.9); // 224 ms
  assert.equal(env.sources[0].stopped, false, "224 ms of loud sound is not enough");
  frame(0.3); // a quiet frame resets the count
  for (let i = 0; i < 7; i++) frame(0.9);
  assert.equal(env.sources[0].stopped, false, "the count starts again after a quiet frame");
  frame(0.9); // 256 ms in a row
  assert.equal(env.sources[0].stopped, true, "250 ms of loud speech stops the reply");
});

test("waiting utterance: released on the next task, not inside the panel's own onAgentBusy(false) call", async () => {
  const env = makeEnv();
  const { v, ws, transcripts } = await boot(env);
  v.onAgentBusy(true);
  ws.emit("message", { data: JSON.stringify({ t: "text", id: "utt_1", text: "held one", lang: "en", ms: 5 }) });
  v.onAgentBusy(false);
  assert.deepEqual(transcripts, [], "not delivered synchronously: the panel is still finishing the previous reply");
  v.onAgentBusy(true); // the panel got busy again before the next task: keep holding
  await tick();
  assert.deepEqual(transcripts, []);
  v.onAgentBusy(false);
  await tick();
  assert.deepEqual(transcripts, ["held one"]);
});
