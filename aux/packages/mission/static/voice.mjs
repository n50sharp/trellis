// Browser voice client: mic + Silero VAD, trellis-voice.v1 WebSocket, and gapless PCM playback.
// Implements the voice protocol.
import { createEchoGuard } from "./voice-echo.mjs";
import { createVoicePlayer } from "./voice-player.mjs";

const MAX_UTT_SAMPLES = 16000 * 30;
const MAX_SAY_CHARS = 400;
const COMMA_TARGET_CHARS = 200;

// Echo guard: Trellis's own voice leaks from the speakers into the mic, so while it speaks
// the voice detector needs a louder, longer sound before it counts as the owner talking over it.
const VAD_BASE = { positiveSpeechThreshold: 0.5, negativeSpeechThreshold: 0.35, minSpeechMs: 150 };
const VAD_WHILE_SPEAKING = { positiveSpeechThreshold: 0.8, negativeSpeechThreshold: 0.65, minSpeechMs: 250 };
// The owner's turn ends after 2000 ms of silence (owner, 17 Dec: "before i finish my statement, it started processing").
// vad-web's own default is 1400 ms, and his mid-sentence pauses run longer. Real-browser check: scripts/v131a_pause_gate.mjs
export const VAD_BY_LANG = Object.freeze({
  en: Object.freeze({ redemptionMs: 2000, minSpeechMs: 150, preSpeechPadMs: 250 }),
  zh: Object.freeze({ redemptionMs: 2000, minSpeechMs: 120, preSpeechPadMs: 200 }),
  auto: Object.freeze({ redemptionMs: 2000, minSpeechMs: 150, preSpeechPadMs: 250 }),
});

/** Return initial vad-web MicVAD options for the selected language. */
export function vadOptionsForLang(lang = "auto") {
  const norm = String(lang || "auto").toLowerCase();
  const key = norm.startsWith("zh") ? "zh" : norm.startsWith("en") ? "en" : "auto";
  return { ...VAD_BASE, ...VAD_BY_LANG[key] };
}
const BARGE_MIN_SPEECH_MS = 250;
// Loud sound over a sentence we know is playing may be that sentence coming back through the mic, so it cuts nothing
// by itself: this much audio is transcribed first, and only words that are not the reply cut it (card t_20a11b02).
const PROBE_SAMPLES = 1600 * 16;
const PROBE_PREROLL_FRAMES = 10; // the loud trigger is 250 ms in: keep the start of the first word
const VAD_FRAME_MS = 32;
const INTERRUPTED_LABEL = "(interrupted)";
const ACK_DELAY_MS = 3000;
const ACK_EN = "Working on it.";
const ACK_ZH = "正在处理。";
const VOICED_HANGOVER_MS = 700;
const READY_TIMEOUT_MS = 20_000;
const SILENT_MIC_TIMEOUT_MS = 8_000;
const SILENT_MIC_POLL_MS = 250;
const SILENT_MIC_FLOOR = 0.005;
const SILENT_MIC_HINT = "No sound from the microphone. Check the input device.";
const RECOVERY_TIMEOUT_MS = 30_000;
const SNAPSHOT_MAX_AGE_MS = 5000;
const ANNOUNCEMENT_MAX_AGE_MS = 2 * 60 * 1000;
const MAX_ANNOUNCEMENT_RETRIES = 1;

/**
 * Return true only when all five speech-timing guards are false and the snapshot is at most 5 s old.
 * @param {object} snapshot
 * @param {number} [nowMs]
 * @returns {boolean}
 */
export function isSpeechTimingQuiet(snapshot, nowMs = Date.now()) {
  if (!snapshot || typeof snapshot.at !== "number") return false;
  if (nowMs - snapshot.at > SNAPSHOT_MAX_AGE_MS) return false;
  return !snapshot.ownerSpeaking
    && !snapshot.playbackActive
    && !snapshot.replyPending
    && !snapshot.utteranceBeingSent
    && !snapshot.toolRunning;
}

export function detectLang(text, hint) {
  if (typeof hint === "string" && hint.toLowerCase().startsWith("zh")) return "zh";
  return /[\u4e00-\u9fff]/.test(String(text || "")) ? "zh" : "en";
}

export function pickBrowserVoice(voices, targetLang) {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const prefix = targetLang === "zh" ? "zh" : "en";
  const matching = voices.filter((v) => String(v?.lang || "").toLowerCase().startsWith(prefix));
  if (matching.length === 0) return null;
  if (targetLang === "zh") {
    return matching.find((v) => String(v.lang).toLowerCase() === "zh-cn") || matching[0];
  }
  return matching.find((v) => v.default) || matching.find((v) => String(v.lang).toLowerCase() === "en-us") || matching[0];
}

/**
 * Convert Float32 [-1, 1] mono PCM samples into base64 little-endian Int16 PCM.
 * @param {Float32Array} float32
 * @returns {string}
 */
export function float32ToInt16Base64(float32) {
  if (!float32 || float32.length === 0) return "";
  const count = Math.min(float32.length, MAX_UTT_SAMPLES);
  const bytes = new Uint8Array(count * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < count; i++) {
    const clamped = Math.max(-1, Math.min(1, float32[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(i * 2, int16, true);
  }
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return globalThis.btoa(bin);
}

/**
 * Split a long clause (> 200 chars) at a comma near 200 chars, or hard-cap at 400 chars.
 * @param {string} sentence
 * @returns {string[]}
 */
function splitLongSentence(sentence) {
  const out = [];
  let rest = sentence.trim();
  while (rest.length > COMMA_TARGET_CHARS) {
    let splitIdx = -1;
    // Prefer a comma/semicolon near 200 chars (search window 100..260, or up to 400).
    for (let i = Math.min(rest.length - 1, 260); i >= 80; i--) {
      const ch = rest[i];
      if (ch === "," || ch === "，" || ch === ";" || ch === "；" || ch === "、") {
        splitIdx = i + 1;
        break;
      }
    }
    if (splitIdx === -1 && rest.length > MAX_SAY_CHARS) {
      for (let i = MAX_SAY_CHARS - 1; i >= 100; i--) {
        if (rest[i] === "," || rest[i] === "，" || rest[i] === " ") {
          splitIdx = i + 1;
          break;
        }
      }
      if (splitIdx === -1) splitIdx = MAX_SAY_CHARS;
    }
    if (splitIdx === -1) break;
    const head = rest.slice(0, splitIdx).trim();
    if (head) out.push(head);
    rest = rest.slice(splitIdx).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * What Talk says of a reply: its outcome. The first paragraph (after the agent's name, also when the name comes again after a sentence
 * said before a tool), a table as its first line only, and Markdown as plain words.
 */
function spokenText(text) {
  let rest = text.trim();
  // the chat page leaves the name here (chat-cards.mjs)
  const name = globalThis.document?.documentElement?.dataset?.agentName;
  if (name) rest = rest.split(new RegExp(`(?:^|\\n\\n)${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}:`, "iu")).at(-1).trim();
  const lines = [];
  for (const line of rest.split("\n")) {
    if (!line.trim()) break;
    if (/^\s*\|/.test(line)) {
      lines.push(line.replace(/^\s*\||\|\s*$/g, "").replace(/\s*\|\s*/g, ", ").trim());
      break;
    }
    lines.push(line);
  }
  return lines
    .join("\n")
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/~~(.+?)~~/g, "$1")
    .replace(/^[ \t]{0,3}(?:#{1,6}|>|[-*+]|\d+[.)])[ \t]+/gm, "")
    .replace(/(?<!\*)\*(?!\*)(.+?)(?<!\*)\*(?!\*)/g, "$1")
    .trim();
}

/**
 * Split text into speakable sentences (English . ? ! ; Chinese 。？！ ; long ones at a comma near 200 chars).
 * @param {string} text
 * @returns {string[]}
 */
export function splitSentences(text) {
  if (typeof text !== "string") return [];
  const trimmed = spokenText(text);
  if (!trimmed) return [];

  const raw = [];
  let start = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    const isZhEnd = ch === "。" || ch === "？" || ch === "！";
    const isEnEnd = ch === "." || ch === "?" || ch === "!";
    if (isZhEnd) {
      let end = i + 1;
      while (end < trimmed.length && (trimmed[end] === "。" || trimmed[end] === "？" || trimmed[end] === "！" || trimmed[end] === "”" || trimmed[end] === "」")) {
        end += 1;
      }
      raw.push(trimmed.slice(start, end).trim());
      start = end;
      i = end - 1;
    } else if (isEnEnd) {
      const prev = i > 0 ? trimmed[i - 1] : "";
      const next = i + 1 < trimmed.length ? trimmed[i + 1] : "";
      // Avoid splitting inside decimal numbers like 3.14
      if (ch === "." && /\d/.test(prev) && /\d/.test(next)) continue;
      let end = i + 1;
      while (end < trimmed.length && (trimmed[end] === "." || trimmed[end] === "?" || trimmed[end] === "!" || trimmed[end] === '"' || trimmed[end] === "'")) {
        end += 1;
      }
      if (end === trimmed.length || /\s/.test(trimmed[end])) {
        raw.push(trimmed.slice(start, end).trim());
        start = end;
        i = end - 1;
      }
    }
  }
  if (start < trimmed.length) {
    const tail = trimmed.slice(start).trim();
    if (tail) raw.push(tail);
  }

  const result = [];
  for (const s of raw) {
    if (!s) continue;
    if (s.length > COMMA_TARGET_CHARS) {
      result.push(...splitLongSentence(s));
    } else {
      result.push(s);
    }
  }
  return result;
}

function loadVadScript(doc, win, assetsBase) {
  if (win?.vad?.MicVAD) return Promise.resolve(win.vad.MicVAD);
  const base = String(assetsBase || "").replace(/\/+$/, "");
  const src = `${base}/bundle.min.js`;
  return new Promise((resolve, reject) => {
    if (!doc || typeof doc.createElement !== "function") {
      reject(new Error("Document unavailable to load voice detector"));
      return;
    }
    const script = doc.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => {
      if (win?.vad?.MicVAD) {
        resolve(win.vad.MicVAD);
      } else {
        reject(new Error("Voice detector failed to initialize"));
      }
    };
    script.onerror = () => reject(new Error("Could not load voice detector"));
    const target = doc.head || doc.documentElement || doc.body;
    if (!target || typeof target.appendChild !== "function") {
      reject(new Error("Document head unavailable"));
      return;
    }
    target.appendChild(script);
  });
}

function plainReason(err, fallback = "Voice error") {
  const msg = err && typeof err.message === "string" ? err.message : String(err || "");
  const oneLine = msg.replace(/[\r\n]+/g, " ").trim();
  return oneLine || fallback;
}

/**
 * Create a browser voice session controller.
 * @param {object} opts
 * @param {Document} [opts.doc]
 * @param {Window} [opts.win]
 * @param {string} opts.wsUrl
 * @param {string} opts.assetsBase
 * @param {"auto"|"en"|"zh"} [opts.lang="auto"]
 * @param {(text: string, lang: string, msg: object) => void} [opts.onTranscript]
 * @param {(state: string, reason?: string) => void} [opts.onState]
 * @param {(err: object) => void} [opts.onError]
 * @param {typeof WebSocket} [opts.WebSocket]
 * @param {typeof AudioContext} [opts.AudioContext]
 * @param {SpeechSynthesis} [opts.speechSynthesis] browser voice the panel speaks replies with (cancelled on barge-in)
 * @param {typeof SpeechSynthesisUtterance} [opts.SpeechSynthesisUtterance]
 * @param {() => number} [opts.now]
 * @param {typeof setTimeout} [opts.setTimeout]
 * @param {typeof clearTimeout} [opts.clearTimeout]
 * @param {(info: {text: string, heard: string|null}) => void} [opts.onInterrupted] the owner talked over a reply
 */
export function createVoice({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  wsUrl,
  assetsBase,
  lang = "auto",
  onTranscript,
  onState,
  onError,
  WebSocket: WebSocketCtor = globalThis.WebSocket,
  AudioContext: AudioContextCtor = globalThis.AudioContext || globalThis.webkitAudioContext,
  speechSynthesis: synth = win?.speechSynthesis ?? null,
  SpeechSynthesisUtterance: UtteranceCtor = win?.SpeechSynthesisUtterance ?? globalThis.SpeechSynthesisUtterance ?? null,
  now = () => Date.now(),
  setTimeout: setTimer = win?.setTimeout?.bind(win) ?? globalThis.setTimeout,
  clearTimeout: clearTimer = win?.clearTimeout?.bind(win) ?? globalThis.clearTimeout,
  onInterrupted,
} = {}) {
  let state = "off";
  let muted = false;
  let seqCounter = 0;
  let stream = null;
  let vad = null;
  let ws = null;
  let stopped = false;

  const droppedIds = new Set();
  const queuedSayIds = new Set();
  let currentPcmId = null;

  // Talk-over bookkeeping
  const sayTexts = new Map(); // say id -> sentence (server voice path)
  let agentBusy = false;
  let waitingText = null; // at most one heard utterance waits for the panel to be free
  let releaseTimer = null; // a held utterance is released on the next task (see onAgentBusy)
  let lastReply = null; // the newest reply text the panel told us about
  let lastHeard = null; // last sentence of that reply that finished playing
  let interruption = null; // { heard } until the next spoken message carries it to the agent
  let synthGen = 0;
  let synthRecords = []; // browser-voice sentences that are still playing
  let restoreSynthSpeak = null;
  let echoOn = false;
  let bargedThisSpeech = false;
  let queuedAtBarge = []; // reply sentences the barge-in cut before they started playing
  let startedWhileSpeaking = false;
  let loudMs = 0;
  // Loud sound over an audible sentence, not yet known to be the owner: { startAt, queued, frames, probeId }
  let talkOver = null;
  let preroll = [];
  const probeIds = new Set();
  const echoGuard = createEchoGuard(now);
  const echoChecks = new Map(); // utt id -> { isOwnReply(transcript), cutIfOwner }

  // Working-on-it ack, tool status, and SpeechTiming state
  const internalUtterances = new WeakSet();
  let ackTimer = null;
  let readyTimer = null;
  let micLevelTimer = null;
  let micCtx = null;
  let micSource = null;
  let micAnalyser = null;
  let silentSince = 0;
  let silentHintShown = false;
  let announceTimer = null;
  let recoveryTimer = null;
  let awaitingReply = false;
  let toolRunning = false;
  let ownerSpeakingRaw = false;
  let speechStartAt = 0;
  let lastVoicedAt = 0;
  let utteranceBeingSent = false;
  let uttSentAt = 0;
  let announcementQueue = [];
  let activeAnnouncement = null;
  const receipts = { deferred: [], interrupted: [], spoken: [] };

  const player = createVoicePlayer({
    AudioContext: AudioContextCtor,
    sampleRate: 24000,
    onIdle: () => {
      refreshEcho();
      if (state === "speaking" && !stopped) {
        setState(muted ? "muted" : "listening");
      }
      maybeSpeakAnnouncement();
    },
  });

  function pruneStaleSynth(t = now()) {
    if (synthRecords.length === 0) return;
    const before = synthRecords.length;
    synthRecords = synthRecords.filter((r) => {
      const fresh = t - r.at < RECOVERY_TIMEOUT_MS;
      if (!fresh) r.endAudible?.();
      return fresh;
    });
    if (synthRecords.length !== before) refreshEcho();
  }

  function isSpeaking() {
    pruneStaleSynth();
    return player.isPlaying || synthRecords.length > 0;
  }

  function applyVadOptions(opts) {
    if (!vad || typeof vad.setOptions !== "function") return;
    try {
      vad.setOptions({ ...opts });
    } catch {}
  }

  // Raise the detector's bar while Trellis speaks, restore it after.
  function refreshEcho() {
    const speaking = isSpeaking();
    if (speaking === echoOn) return;
    echoOn = speaking;
    if (!speaking) loudMs = 0;
    applyVadOptions(speaking ? VAD_WHILE_SPEAKING : VAD_BASE);
  }

  // The panel speaks replies with the browser's speechSynthesis; watch each sentence so we know
  // when Trellis is talking and which sentence was fully heard. Nothing is spoken from here.
  function watchSynth() {
    if (!synth || typeof synth.speak !== "function" || restoreSynthSpeak) return;
    const original = synth.speak;
    const wrapped = function speak(u) {
      if (u && typeof u === "object") {
        const rec = { u, gen: synthGen, at: now(), done: false, endAudible: null, prevEnd: u.onend, prevErr: u.onerror };
        synthRecords.push(rec);
        const prevStart = u.onstart;
        u.onstart = (ev) => {
          if (!rec.done) rec.endAudible ??= echoGuard.audible(u.text);
          try { prevStart?.call(u, ev); } catch {}
        };
        u.onend = (ev) => {
          if (rec.done) return;
          rec.done = true;
          rec.endAudible?.();
          synthRecords = synthRecords.filter((r) => r !== rec);
          if (rec.gen === synthGen && !internalUtterances.has(u) && typeof u.text === "string" && u.text) {
            lastHeard = u.text;
          }
          refreshEcho();
          try { rec.prevEnd?.call(u, ev); } catch {}
          maybeSpeakAnnouncement();
        };
        u.onerror = (ev) => {
          if (rec.done) return;
          rec.done = true;
          rec.endAudible?.();
          synthRecords = synthRecords.filter((r) => r !== rec);
          refreshEcho();
          try { rec.prevErr?.call(u, ev); } catch {}
          maybeSpeakAnnouncement();
        };
        refreshEcho();
      }
      return original.call(this, u);
    };
    try {
      synth.speak = wrapped;
    } catch {
      return;
    }
    restoreSynthSpeak = () => {
      try {
        if (synth.speak === wrapped) synth.speak = original;
      } catch {}
      restoreSynthSpeak = null;
    };
  }

  function cancelSynth() {
    synthGen += 1;
    const pending = synthRecords;
    synthRecords = [];
    if (synth && typeof synth.cancel === "function") {
      try { synth.cancel(); } catch {}
    }
    // a browser may fire nothing on cancel: finish each sentence ourselves so the panel's counters drain
    for (const rec of pending) {
      if (rec.done) continue;
      rec.done = true;
      rec.endAudible?.();
      try { rec.prevErr?.call(rec.u, { type: "error", error: "interrupted", utterance: rec.u }); } catch {}
    }
  }

  // The panel rebuilds its whole log from its messages array on every draw (assist-panel.mjs draw ->
  // log.replaceChildren), so a tag added to a bubble would vanish at the next draw. We remember which
  // answers were cut off (their text, plus which copy of that text) and tag them again after each draw.
  const STORE_KEY = "trellis.voice.interrupted";
  const STORE_MAX = 20;
  let interruptedMarks = loadMarks(); // [{ key, n }] n = how many same-text agent bubbles come before it
  let logObserver = null;

  function loadMarks() {
    try {
      const raw = JSON.parse(win?.localStorage?.getItem?.(STORE_KEY) || "[]");
      return Array.isArray(raw)
        ? raw.filter((m) => m && typeof m.key === "string" && Number.isInteger(m.n)).slice(-STORE_MAX)
        : [];
    } catch {
      return [];
    }
  }

  function saveMarks() {
    try { win?.localStorage?.setItem?.(STORE_KEY, JSON.stringify(interruptedMarks)); } catch {}
  }

  function bubbleKey(bubble) {
    try {
      const textEl = bubble.querySelector?.(".assist-msg-text");
      return String((textEl ? textEl.textContent : bubble.textContent) ?? "").trim();
    } catch {
      return "";
    }
  }

  function tagBubble(bubble) {
    if (!bubble || bubble.getAttribute?.("data-interrupted") === "1") return;
    bubble.setAttribute?.("data-interrupted", "1");
    const tag = doc.createElement("span");
    tag.className = "assist-msg-interrupted";
    tag.textContent = INTERRUPTED_LABEL;
    bubble.appendChild?.(tag);
  }

  // Tag every remembered cut-off answer that is on screen (after a redraw or a reload).
  function reapplyInterruptedTags() {
    if (!interruptedMarks.length) return;
    try {
      const seen = new Map();
      for (const bubble of Array.from(doc?.querySelectorAll?.(".assist-msg-agent") ?? [])) {
        const key = bubbleKey(bubble);
        if (!key) continue;
        const n = seen.get(key) ?? 0;
        seen.set(key, n + 1);
        if (interruptedMarks.some((m) => m.key === key && m.n === n)) tagBubble(bubble);
      }
    } catch {}
  }

  function watchLog() {
    unwatchLog();
    try {
      const logEl = doc?.querySelector?.(".assist-log");
      const Observer = win?.MutationObserver ?? globalThis.MutationObserver;
      if (logEl && typeof Observer === "function") {
        logObserver = new Observer(() => reapplyInterruptedTags());
        logObserver.observe(logEl, { childList: true });
      }
    } catch {
      logObserver = null;
    }
    reapplyInterruptedTags();
  }

  function unwatchLog() {
    try { logObserver?.disconnect?.(); } catch {}
    logObserver = null;
  }

  function markInterruptedBubble() {
    try {
      const list = Array.from(doc?.querySelectorAll?.(".assist-msg-agent") ?? []);
      const bubble = list.length ? list[list.length - 1] : null;
      if (!bubble || bubble.getAttribute?.("data-interrupted") === "1") return;
      const key = bubbleKey(bubble);
      if (key) {
        const n = list.slice(0, -1).filter((b) => bubbleKey(b) === key).length;
        interruptedMarks = [...interruptedMarks.filter((m) => !(m.key === key && m.n === n)), { key, n }].slice(-STORE_MAX);
        saveMarks();
      }
      tagBubble(bubble);
    } catch {}
  }

  function scheduleTimer(fn, delayMs) {
    const id = setTimer(fn, delayMs);
    if (id && typeof id.unref === "function") id.unref();
    return id;
  }

  function clearOneTimer(id) {
    if (id !== null) {
      try { clearTimer(id); } catch {}
    }
    return null;
  }

  function clearAckTimer() {
    ackTimer = clearOneTimer(ackTimer);
  }

  function clearReadyTimer() {
    readyTimer = clearOneTimer(readyTimer);
  }

  function stopMicMonitor() {
    micLevelTimer = clearOneTimer(micLevelTimer);
    if (micSource && typeof micSource.disconnect === "function") {
      try { micSource.disconnect(); } catch {}
    }
    micSource = null;
    micAnalyser = null;
    if (micCtx && typeof micCtx.close === "function") {
      try { Promise.resolve(micCtx.close()).catch(() => {}); } catch {}
    }
    micCtx = null;
  }

  function sampleMicRms() {
    if (!micAnalyser) return 0;
    const size = micAnalyser.fftSize || 256;
    if (typeof micAnalyser.getFloatTimeDomainData === "function") {
      const buf = new Float32Array(size);
      micAnalyser.getFloatTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
      return Math.sqrt(sum / (buf.length || 1));
    }
    if (typeof micAnalyser.getByteTimeDomainData === "function") {
      const buf = new Uint8Array(size);
      micAnalyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (let i = 0; i < buf.length; i++) {
        const v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      return Math.sqrt(sum / (buf.length || 1));
    }
    return 0;
  }

  function startMicMonitor() {
    stopMicMonitor();
    if (!stream || typeof AudioContextCtor !== "function") return;
    try {
      micCtx = new AudioContextCtor();
      if (typeof micCtx.createMediaStreamSource !== "function" || typeof micCtx.createAnalyser !== "function") {
        stopMicMonitor();
        return;
      }
      micSource = micCtx.createMediaStreamSource(stream);
      micAnalyser = micCtx.createAnalyser();
      micSource.connect(micAnalyser);
    } catch {
      stopMicMonitor();
      return;
    }
    silentSince = now();
    silentHintShown = false;
    const poll = () => {
      micLevelTimer = null;
      if (stopped || !micAnalyser) return;
      const t = now();
      if (muted || sampleMicRms() >= SILENT_MIC_FLOOR) {
        silentSince = t;
      } else if (!silentHintShown && t - silentSince >= SILENT_MIC_TIMEOUT_MS) {
        silentHintShown = true;
        onError?.({ message: SILENT_MIC_HINT });
      }
      micLevelTimer = scheduleTimer(poll, SILENT_MIC_POLL_MS);
    };
    micLevelTimer = scheduleTimer(poll, SILENT_MIC_POLL_MS);
  }

  function clearTimingTimers() {
    announceTimer = clearOneTimer(announceTimer);
    recoveryTimer = clearOneTimer(recoveryTimer);
  }

  function isOwnerSpeaking(t = now()) {
    if (ownerSpeakingRaw) {
      if (speechStartAt > 0 && t - speechStartAt >= RECOVERY_TIMEOUT_MS) {
        ownerSpeakingRaw = false;
      } else {
        return true;
      }
    }
    if (lastVoicedAt > 0 && t - lastVoicedAt < VOICED_HANGOVER_MS) return true;
    return false;
  }

  function isUtteranceSending(t = now()) {
    if (utteranceBeingSent && uttSentAt > 0 && t - uttSentAt >= RECOVERY_TIMEOUT_MS) {
      utteranceBeingSent = false;
    }
    return utteranceBeingSent;
  }

  function timingSnapshot(t = now()) {
    return {
      at: t,
      ownerSpeaking: isOwnerSpeaking(t),
      playbackActive: isSpeaking(),
      replyPending: agentBusy || awaitingReply,
      utteranceBeingSent: isUtteranceSending(t),
      toolRunning,
    };
  }

  function scheduleAnnouncementCheck(delayMs) {
    if (stopped) return;
    announceTimer = clearOneTimer(announceTimer);
    announceTimer = scheduleTimer(() => {
      announceTimer = null;
      maybeSpeakAnnouncement();
    }, delayMs);
  }

  function scheduleRecovery(delayMs) {
    if (stopped) return;
    recoveryTimer = clearOneTimer(recoveryTimer);
    recoveryTimer = scheduleTimer(() => {
      recoveryTimer = null;
      maybeSpeakAnnouncement();
    }, delayMs);
  }

  function maybeSpeakAnnouncement() {
    if (stopped || activeAnnouncement || announcementQueue.length === 0) return;
    const t = now();
    announcementQueue = announcementQueue.filter((item) => t - item.arrivedAt <= ANNOUNCEMENT_MAX_AGE_MS);
    if (announcementQueue.length === 0) return;

    const snap = timingSnapshot(t);
    if (!isSpeechTimingQuiet(snap, t)) {
      const head = announcementQueue[0];
      if (!head.deferredRecorded) {
        head.deferredRecorded = true;
        receipts.deferred.push({ id: head.id, text: head.text, at: t });
      }
      if (snap.ownerSpeaking) {
        if (ownerSpeakingRaw && speechStartAt > 0) {
          scheduleRecovery(Math.max(1, RECOVERY_TIMEOUT_MS - (t - speechStartAt)));
        } else if (!ownerSpeakingRaw && lastVoicedAt > 0) {
          scheduleAnnouncementCheck(Math.max(1, VOICED_HANGOVER_MS - (t - lastVoicedAt)));
        }
      } else if (snap.utteranceBeingSent && uttSentAt > 0) {
        scheduleRecovery(Math.max(1, RECOVERY_TIMEOUT_MS - (t - uttSentAt)));
      }
      return;
    }

    const item = announcementQueue.shift();
    activeAnnouncement = item;
    const annLang = detectLang(item.text);
    const started = speakBrowserLine(item.text, annLang, {
      internal: true,
      onAllEnd: () => {
        if (activeAnnouncement !== item) return;
        activeAnnouncement = null;
        receipts.spoken.push({ id: item.id, text: item.text, at: now() });
        maybeSpeakAnnouncement();
      },
      onInterrupted: () => {
        if (activeAnnouncement === item) activeAnnouncement = null;
      },
    });
    if (!started) {
      activeAnnouncement = null;
      maybeSpeakAnnouncement();
    }
  }

  function speakBrowserLine(text, speechLang, { internal = true, onAllEnd, onInterrupted: onCut } = {}) {
    if (!synth || typeof synth.speak !== "function") return false;
    const sentences = splitSentences(text);
    if (sentences.length === 0) return false;
    let chosenVoice = null;
    if (typeof synth.getVoices === "function") {
      chosenVoice = pickBrowserVoice(synth.getVoices(), speechLang);
      if (!chosenVoice) return false;
    }
    const genAtStart = synthGen;
    let remaining = sentences.length;
    let failed = false;
    for (const sentence of sentences) {
      const u = UtteranceCtor
        ? new UtteranceCtor(sentence)
        : { text: sentence, lang: "", voice: null, onend: null, onerror: null };
      u.lang = chosenVoice?.lang || (speechLang === "zh" ? "zh-CN" : "en-US");
      if (chosenVoice) u.voice = chosenVoice;
      if (internal) internalUtterances.add(u);
      u.onend = () => {
        if (failed || genAtStart !== synthGen) return;
        remaining -= 1;
        if (remaining <= 0) onAllEnd?.();
      };
      u.onerror = () => {
        if (failed) return;
        failed = true;
        onCut?.();
      };
      synth.speak(u);
    }
    return true;
  }

  function deliverTranscript(text, langOut, msg) {
    const clean = String(text ?? "").trim();
    if (clean) {
      clearAckTimer();
      awaitingReply = true;
      const qLang = detectLang(clean, langOut);
      ackTimer = scheduleTimer(() => {
        ackTimer = null;
        if (stopped || muted || !awaitingReply || isOwnerSpeaking(now()) || isSpeaking()) return;
        speakBrowserLine(qLang === "zh" ? ACK_ZH : ACK_EN, qLang, { internal: true });
      }, ACK_DELAY_MS);
    }
    try {
      onTranscript?.(text, langOut, msg);
    } catch {}
  }

  function setState(next, reason) {
    state = next;
    try {
      onState?.(next, reason);
    } catch {}
  }

  function nextId(prefix) {
    seqCounter += 1;
    return `${prefix}_${seqCounter}`;
  }

  function sendJson(frame) {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  function teardown(nextState = "off", reason) {
    stopped = true;
    clearAckTimer();
    clearReadyTimer();
    stopMicMonitor();
    clearTimingTimers();
    awaitingReply = false;
    toolRunning = false;
    ownerSpeakingRaw = false;
    utteranceBeingSent = false;
    activeAnnouncement = null;
    announcementQueue = [];
    unwatchLog();
    const currentVad = vad;
    vad = null;
    if (currentVad) {
      try {
        if (typeof currentVad.pause === "function") currentVad.pause();
      } catch {}
      try {
        if (typeof currentVad.destroy === "function") currentVad.destroy();
      } catch {}
    }

    const currentStream = stream;
    stream = null;
    if (currentStream && typeof currentStream.getTracks === "function") {
      try {
        for (const track of currentStream.getTracks()) {
          try {
            track.stop();
          } catch {}
        }
      } catch {}
    }

    const currentWs = ws;
    ws = null;
    if (currentWs) {
      try {
        if (currentWs.readyState === 1) {
          currentWs.send(JSON.stringify({ t: "bye" }));
        }
      } catch {}
      try {
        currentWs.close();
      } catch {}
    }

    try {
      player.close();
    } catch {}
    cancelSynth();
    try { restoreSynthSpeak?.(); } catch {}

    queuedSayIds.clear();
    sayTexts.clear();
    echoChecks.clear();
    talkOver = null;
    preroll = [];
    probeIds.clear();
    currentPcmId = null;
    waitingText = null;
    if (releaseTimer) clearTimeout(releaseTimer);
    releaseTimer = null;
    interruption = null;
    echoOn = false;
    bargedThisSpeech = false;
    startedWhileSpeaking = false;
    loudMs = 0;
    setState(nextState, reason);
  }

  function handleMessage(ev) {
    if (stopped) return;
    let msg;
    try {
      msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    } catch {
      return;
    }
    if (!msg || typeof msg.t !== "string") return;

    switch (msg.t) {
      case "ready": {
        clearReadyTimer();
        setState(muted ? "muted" : "listening");
        startMicMonitor();
        if (vad && !muted && typeof vad.start === "function") {
          try {
            vad.start();
          } catch {}
        }
        break;
      }
      case "text": {
        if (probeIds.delete(msg.id)) {
          onProbeText(msg.id, msg.text || "");
          break;
        }
        utteranceBeingSent = false;
        const heard = msg.text || "";
        const check = echoChecks.get(msg.id);
        echoChecks.delete(msg.id);
        if (check?.isOwnReply(heard)) {
          // Nobody spoke: post nothing, and do not tell the agent it was interrupted.
          interruption = null;
          setState(muted ? "muted" : "listening");
          maybeSpeakAnnouncement();
          break;
        }
        if (check?.cutIfOwner && heard.trim() && isSpeaking()) cutReply();
        if (agentBusy && heard.trim()) {
          // Speech never cancels a running agent turn: keep what was heard until the panel is free.
          // Only one waits; a newer one replaces it.
          waitingText = { text: heard, lang: msg.lang || lang, msg };
          setState("thinking");
          break;
        }
        deliverTranscript(heard, msg.lang || lang, msg);
        maybeSpeakAnnouncement();
        break;
      }
      case "pcm": {
        const id = msg.id;
        if (!id || droppedIds.has(id)) return;
        if (currentPcmId && currentPcmId !== id) {
          droppedIds.add(currentPcmId);
        }
        currentPcmId = id;
        queuedSayIds.delete(id);
        setState("speaking");
        player.enqueue(msg.pcm16, msg.rate || 24000);
        refreshEcho();
        if (msg.last) {
          droppedIds.add(id);
          if (currentPcmId === id) currentPcmId = null;
        }
        break;
      }
      case "said": {
        if (msg.id) {
          if (!droppedIds.has(msg.id) && sayTexts.has(msg.id)) lastHeard = sayTexts.get(msg.id);
          sayTexts.delete(msg.id);
          droppedIds.add(msg.id);
          queuedSayIds.delete(msg.id);
          if (currentPcmId === msg.id) currentPcmId = null;
        }
        if (state === "speaking" && !player.isPlaying) {
          setState(muted ? "muted" : "listening");
        }
        break;
      }
      case "error": {
        if (probeIds.delete(msg.id)) {
          onProbeText(msg.id, "");
          break;
        }
        clearReadyTimer();
        utteranceBeingSent = false;
        const reason = plainReason({ message: msg.message || msg.code }, "Voice error");
        if (state === "starting") teardown("error", reason);
        else setState("error", reason);
        try {
          onError?.(msg);
        } catch {}
        if (!stopped) maybeSpeakAnnouncement();
        break;
      }
    }
  }

  async function start() {
    if (state !== "off" && state !== "error") return;
    stopped = false;
    setState("starting");
    droppedIds.clear();
    queuedSayIds.clear();
    sayTexts.clear();
    currentPcmId = null;
    watchSynth();
    watchLog();

    try {
      const mediaDevices = win?.navigator?.mediaDevices;
      if (!mediaDevices || typeof mediaDevices.getUserMedia !== "function") {
        throw new Error("Microphone access is not available");
      }
      stream = await mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (stopped) {
        teardown("off");
        return;
      }

      const MicVAD = await loadVadScript(doc, win, assetsBase);
      if (stopped) {
        teardown("off");
        return;
      }

      vad = await MicVAD.new({
        stream,
        // vad-web and onnxruntime-web join these with a bare file name, so the folder needs its trailing slash
        baseAssetPath: `${String(assetsBase || "").replace(/\/+$/, "")}/`,
        onnxWASMBasePath: `${String(assetsBase || "").replace(/\/+$/, "")}/`,
        // The voice pack ships only silero_vad_v5.onnx (32 ms frames, see VAD_FRAME_MS); vad-web 0.0.31 defaults to "legacy"
        model: "v5",
        ...vadOptionsForLang(lang),
        onFrameProcessed: (probs, frame) => {
          // Barge-in needs 250 ms of loud speech while Trellis talks, with or without setOptions: vad-web 0.0.31 fires
          // onSpeechStart on the FIRST frame over the bar (~32 ms), so one loud echo frame must not stop the reply.
          if (stopped || muted) return;
          const p = probs && typeof probs.isSpeech === "number" ? probs.isSpeech : 0;
          if (!isSpeaking()) {
            loudMs = 0;
            preroll = [];
            if (ownerSpeakingRaw && p >= VAD_BASE.negativeSpeechThreshold) {
              lastVoicedAt = now();
            }
            return;
          }
          loudMs = p >= VAD_WHILE_SPEAKING.positiveSpeechThreshold ? loudMs + VAD_FRAME_MS : 0;
          if (frame) {
            if (talkOver) talkOver.frames.push(frame.slice());
            else preroll = [...preroll.slice(1 - PROBE_PREROLL_FRAMES), frame.slice()];
          }
          if (loudMs >= BARGE_MIN_SPEECH_MS && !talkOver) {
            if (synthRecords.some((r) => r.endAudible)) {
              talkOver = { startAt: now(), queued: unstartedSentences(), frames: preroll, probeId: null };
              preroll = [];
            } else {
              bargeIn();
            }
          }
          if (talkOver && !talkOver.probeId) sendProbe();
        },
        onVADMisfire: () => {
          talkOver = null;
        },
        onSpeechStart: () => {
          if (stopped || muted) return;
          if (isSpeaking()) {
            startedWhileSpeaking = true;
            // never barge in here: the 250 ms loud-time counter in onFrameProcessed decides (see above)
            return;
          }
          startedWhileSpeaking = false;
          const t = now();
          ownerSpeakingRaw = true;
          speechStartAt = t;
          lastVoicedAt = t;
          scheduleRecovery(RECOVERY_TIMEOUT_MS);
          setState("hearing you");
        },
        onSpeechEnd: (audioFloat32) => {
          if (stopped || muted) return;
          const barged = bargedThisSpeech;
          const unproven = talkOver; // loud over the reply and not cut yet: the transcript decides
          const wasEcho = startedWhileSpeaking && !barged && !unproven;
          startedWhileSpeaking = false;
          bargedThisSpeech = false;
          talkOver = null;
          if (wasEcho) return; // only Trellis's own voice came back through the speakers
          const t = now();
          ownerSpeakingRaw = false;
          lastVoicedAt = t;
          const pcm16 = float32ToInt16Base64(audioFloat32);
          if (!pcm16) {
            scheduleAnnouncementCheck(VOICED_HANGOVER_MS);
            return;
          }
          const id = nextId("utt");
          echoChecks.set(id, {
            isOwnReply: unproven
              ? echoGuard.capture(unproven.startAt, unproven.queued)
              : echoGuard.capture(speechStartAt, barged ? queuedAtBarge : null),
            cutIfOwner: Boolean(unproven),
          });
          utteranceBeingSent = true;
          uttSentAt = t;
          scheduleRecovery(RECOVERY_TIMEOUT_MS);
          setState("thinking");
          sendJson({ t: "utt", id, rate: 16000, pcm16 });
          scheduleAnnouncementCheck(VOICED_HANGOVER_MS);
        },
      });
      if (stopped) {
        teardown("off");
        return;
      }
      echoOn = false;
      refreshEcho(); // speech may already be playing by the time the detector is ready

      if (typeof WebSocketCtor !== "function") {
        throw new Error("WebSocket is not available");
      }
      ws = new WebSocketCtor(wsUrl, "trellis-voice.v1");
      ws.addEventListener("open", () => {
        if (stopped) return;
        clearReadyTimer();
        readyTimer = scheduleTimer(() => {
          readyTimer = null;
          if (stopped) return;
          teardown("error", "Voice did not start on this machine. Try again.");
        }, READY_TIMEOUT_MS);
        sendJson({ t: "hello", lang });
      });
      ws.addEventListener("message", handleMessage);
      ws.addEventListener("error", () => {
        if (stopped) return;
        teardown("error", "Voice connection error");
      });
      ws.addEventListener("close", () => {
        if (stopped) return;
        teardown("off");
      });
    } catch (err) {
      teardown("error", plainReason(err, "Could not start voice"));
    }
  }

  function stop() {
    if (state === "off" && !stream && !vad && !ws) return;
    teardown("off");
  }

  function mute(on) {
    muted = Boolean(on);
    if (stream && typeof stream.getTracks === "function") {
      try {
        for (const track of stream.getTracks()) {
          track.enabled = !muted;
        }
      } catch {}
    }
    if (vad) {
      try {
        if (muted && typeof vad.pause === "function") vad.pause();
        else if (!muted && typeof vad.start === "function") vad.start();
      } catch {}
    }
    if (state !== "off" && state !== "error" && state !== "starting") {
      setState(muted ? "muted" : "listening");
    }
  }

  function say(text, sayLang) {
    const sentences = splitSentences(text);
    const ids = [];
    for (const sentence of sentences) {
      const id = nextId("say");
      queuedSayIds.add(id);
      sayTexts.set(id, sentence);
      const frame = { t: "say", id, text: sentence };
      if (sayLang) frame.lang = sayLang;
      sendJson(frame);
      ids.push(id);
    }
    return ids;
  }

  const unstartedSentences = () => synthRecords.filter((r) => !r.endAudible).map((r) => r.u.text);

  // Ask the node what the loud sound says so far. One probe at a time, sent as an ordinary utterance.
  function sendProbe() {
    const frames = talkOver.frames;
    const samples = frames.reduce((n, f) => n + f.length, 0);
    if (samples < PROBE_SAMPLES) return;
    const audio = new Float32Array(samples);
    let at = 0;
    for (const f of frames) {
      audio.set(f, at);
      at += f.length;
    }
    talkOver.frames = [];
    talkOver.probeId = nextId("utt");
    talkOver.isOwnReply = echoGuard.capture(now(), unstartedSentences());
    probeIds.add(talkOver.probeId);
    sendJson({ t: "utt", id: talkOver.probeId, rate: 16000, pcm16: float32ToInt16Base64(audio) });
  }

  // A word or two from the middle of a sentence is too little to tell from echo: a short interruption
  // cuts when its whole utterance is transcribed instead.
  function onProbeText(id, text) {
    if (talkOver?.probeId !== id) return; // that speech already ended
    talkOver.probeId = null;
    const words = text.match(/[\p{L}\p{N}]+/gu) ?? [];
    const enough = words.length > 2 || /\p{Script=Han}{4}/u.test(text);
    if (!enough || talkOver.isOwnReply(text) || !isSpeaking()) return;
    talkOver = null;
    bargeIn();
  }

  // Owner spoke over Trellis, and is still speaking.
  function bargeIn() {
    if (stopped || muted || !isSpeaking()) return;
    bargedThisSpeech = true;
    queuedAtBarge = unstartedSentences();
    const t = now();
    ownerSpeakingRaw = true;
    speechStartAt = t;
    lastVoicedAt = t;
    scheduleRecovery(RECOVERY_TIMEOUT_MS);
    cutReply();
  }

  // Order matters: stop the sound here first (same tick, well inside 100 ms), then tell the node,
  // then show "listening". The agent's running turn is NOT touched.
  function cutReply() {
    const hadActiveAnnouncement = Boolean(activeAnnouncement);
    const heard = lastHeard;
    interrupt();
    if (state !== "off" && state !== "error" && state !== "listening") setState("listening");
    if (!hadActiveAnnouncement && lastReply) {
      interruption = { heard };
      markInterruptedBubble();
      try {
        onInterrupted?.({ text: lastReply, heard });
      } catch {}
    } else if (!hadActiveAnnouncement) {
      interruption = { heard };
    }
  }

  function interrupt() {
    if (activeAnnouncement) {
      const item = activeAnnouncement;
      activeAnnouncement = null;
      receipts.interrupted.push({ id: item.id, text: item.text, at: now() });
      if (item.retries < MAX_ANNOUNCEMENT_RETRIES) {
        item.retries += 1;
        announcementQueue.unshift(item);
      }
    }
    player.stop();
    cancelSynth();
    sayTexts.clear();
    refreshEcho();
    if (currentPcmId) {
      droppedIds.add(currentPcmId);
      currentPcmId = null;
    }
    for (const id of queuedSayIds) {
      droppedIds.add(id);
    }
    queuedSayIds.clear();
    sendJson({ t: "interrupt" });
    if (state === "speaking") {
      setState(muted ? "muted" : "listening");
    }
  }

  // Hooks the Agent Chat panel calls (voiceCtrl.onReply / onAgentBusy / onToolStatus / onAnnouncement / beforeSend).
  function onReply(text) {
    clearAckTimer();
    awaitingReply = false;
    lastReply = String(text || "") || null;
    lastHeard = null;
    interruption = null;
    maybeSpeakAnnouncement();
  }

  function onAgentBusy(busy) {
    agentBusy = Boolean(busy);
    if (!agentBusy) {
      clearAckTimer();
      awaitingReply = false;
    }
    if (agentBusy || !waitingText || stopped) {
      if (!agentBusy) maybeSpeakAnnouncement();
      return;
    }
    if (releaseTimer) return;
    // Release on the next task, never inside the panel's own emitAgentBusy(false): the panel still has to push and
    // speak the previous reply first, or the held question's answer is never spoken (and shows above the old answer).
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (agentBusy || !waitingText || stopped) return;
      const held = waitingText;
      waitingText = null;
      deliverTranscript(held.text, held.lang, held.msg);
    }, 0);
  }

  function onToolStatus(name) {
    if (stopped) return;
    const clean = name ? String(name).trim() : "";
    if (clean) {
      toolRunning = true;
      const label = `Using ${clean}...`;
      setState("thinking", label);
      try {
        const statusEl = doc?.querySelector?.(".assist-voice-status");
        if (statusEl) {
          statusEl.textContent = label;
          statusEl.hidden = false;
        }
      } catch {}
    } else {
      toolRunning = false;
      const fallback = muted
        ? "muted"
        : (agentBusy || awaitingReply ? "thinking" : (isSpeaking() ? "speaking" : "listening"));
      setState(fallback);
      maybeSpeakAnnouncement();
    }
  }

  function onAnnouncement(text) {
    if (stopped) return;
    const clean = String(text ?? "").trim();
    if (!clean) return;
    announcementQueue.push({
      id: nextId("ann"),
      text: clean,
      arrivedAt: now(),
      retries: 0,
      deferredRecorded: false,
    });
    maybeSpeakAnnouncement();
  }

  // Tell the agent what the owner actually heard of the answer they cut off. Added once.
  function beforeSend(text) {
    const note = interruption;
    if (!note || muted) return text;
    interruption = null;
    const marker = note.heard
      ? `[I interrupted your last answer after: "${note.heard}"]`
      : "[I interrupted your last answer before I heard any of it]";
    return `${marker}\n${text}`;
  }

  return {
    start,
    stop,
    mute,
    say,
    interrupt,
    onReply,
    onAgentBusy,
    onToolStatus,
    onAnnouncement,
    beforeSend,
    get receipts() {
      return {
        deferred: [...receipts.deferred],
        interrupted: [...receipts.interrupted],
        spoken: [...receipts.spoken],
      };
    },
    get state() {
      return state;
    },
  };
}
