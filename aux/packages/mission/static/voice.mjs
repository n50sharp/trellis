// Browser voice client: mic + Silero VAD, trellis-voice.v1 WebSocket, and gapless PCM playback.
// Implements R77 voice protocol (cards vclient / vserve / vchat).
import { createVoicePlayer } from "./voice-player.mjs";

const MAX_UTT_SAMPLES = 16000 * 30;
const MAX_SAY_CHARS = 400;
const COMMA_TARGET_CHARS = 200;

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
 * Split text into speakable sentences (English . ? ! ; Chinese 。？！ ; long ones at a comma near 200 chars).
 * @param {string} text
 * @returns {string[]}
 */
export function splitSentences(text) {
  if (typeof text !== "string") return [];
  const trimmed = text.trim();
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

  const player = createVoicePlayer({
    AudioContext: AudioContextCtor,
    sampleRate: 24000,
    onIdle: () => {
      if (state === "speaking" && !stopped) {
        setState(muted ? "muted" : "listening");
      }
    },
  });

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

    queuedSayIds.clear();
    currentPcmId = null;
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
        setState(muted ? "muted" : "listening");
        if (vad && !muted && typeof vad.start === "function") {
          try {
            vad.start();
          } catch {}
        }
        break;
      }
      case "text": {
        try {
          onTranscript?.(msg.text || "", msg.lang || lang, msg);
        } catch {}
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
        if (msg.last) {
          droppedIds.add(id);
          if (currentPcmId === id) currentPcmId = null;
        }
        break;
      }
      case "said": {
        if (msg.id) {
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
        const reason = plainReason({ message: msg.message || msg.code }, "Voice error");
        setState("error", reason);
        try {
          onError?.(msg);
        } catch {}
        break;
      }
    }
  }

  async function start() {
    if (state !== "off" && state !== "error") return;
    stopped = false;
    droppedIds.clear();
    queuedSayIds.clear();
    currentPcmId = null;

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
        baseAssetPath: assetsBase,
        onnxWASMBasePath: assetsBase,
        onSpeechStart: () => {
          if (stopped || muted) return;
          setState("hearing you");
        },
        onSpeechEnd: (audioFloat32) => {
          if (stopped || muted) return;
          const pcm16 = float32ToInt16Base64(audioFloat32);
          if (!pcm16) return;
          const id = nextId("utt");
          setState("thinking");
          sendJson({ t: "utt", id, rate: 16000, pcm16 });
        },
      });
      if (stopped) {
        teardown("off");
        return;
      }

      if (typeof WebSocketCtor !== "function") {
        throw new Error("WebSocket is not available");
      }
      ws = new WebSocketCtor(wsUrl, "trellis-voice.v1");
      ws.addEventListener("open", () => {
        if (stopped) return;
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
    if (state !== "off" && state !== "error") {
      setState(muted ? "muted" : "listening");
    }
  }

  function say(text, sayLang) {
    const sentences = splitSentences(text);
    const ids = [];
    for (const sentence of sentences) {
      const id = nextId("say");
      queuedSayIds.add(id);
      const frame = { t: "say", id, text: sentence };
      if (sayLang) frame.lang = sayLang;
      sendJson(frame);
      ids.push(id);
    }
    return ids;
  }

  function interrupt() {
    player.stop();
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

  return {
    start,
    stop,
    mute,
    say,
    interrupt,
    get state() {
      return state;
    },
  };
}
