// Shared DOM-free Talk controller for the Agent Chat page (assist-panel.mjs) and add-on side panel.
// Design: docs/v1.3.0/sidepanel-talk-design.md sections 1, 3, 5 (V13Q); state words from V13H/V13I.

import { createVoice, detectLang, pickBrowserVoice, splitSentences } from "./voice.mjs";

export const TALK_BUSY_ERROR = "Voice is busy: Talk is on in another Kheira window. Stop it there, then try again.";

export const TALK_LABELS = Object.freeze({
  starting: "Starting voice...",
  listening: "Listening",
  "hearing you": "Hearing you",
  thinking: "Thinking",
  speaking: "Speaking",
  muted: "Muted",
});

/**
 * Create a DOM-free Talk controller shared by the web page and the browser add-on panel.
 * @param {object} [opts]
 * @param {typeof createVoice} [opts.createVoice]
 * @param {object} [opts.voiceOpts]
 * @param {() => Promise<any>} [opts.fetchStatus]
 * @param {(text: string) => void} [opts.submit]
 * @param {(ui: { state: string, text: string, error: boolean, talking: boolean, muted: boolean }) => void} [opts.onUi]
 * @param {() => (boolean | Promise<boolean>)} [opts.beforeStart]
 * @param {(text: string) => string} [opts.beforeSend]
 * @param {SpeechSynthesis|null} [opts.synth]
 * @param {typeof SpeechSynthesisUtterance|null} [opts.Utterance]
 */
export function createTalk({
  createVoice: createVoiceFn,
  voiceOpts = {},
  fetchStatus,
  submit,
  onUi,
  beforeStart,
  beforeSend,
  synth = null,
  Utterance = null,
} = {}) {
  const makeVoice = createVoiceFn ?? createVoice;
  const activeSynth = synth ?? null;
  const ActiveUtterance = Utterance ?? null;

  let talking = false;
  let starting = false;
  let voiceReady = false;
  let voiceMuted = false;
  let voiceCtrl = null;
  let closed = false;
  let speakToken = 0;
  let speakingCount = 0;
  let uiSeq = 0;
  const warnedNoVoiceLangs = new Set();

  function idleState() {
    return !voiceReady ? "starting" : (voiceMuted ? "muted" : "listening");
  }

  function emitUi(nextState, reason) {
    uiSeq += 1;
    const state = nextState || "off";
    const error = state === "error";
    const text = error
      ? (reason === "E_BUSY" ? TALK_BUSY_ERROR : String(reason || "Voice error"))
      : (TALK_LABELS[state] ?? "");
    try {
      onUi?.({ state, text, error, talking, muted: voiceMuted });
    } catch {}
  }

  function cancelSpeech() {
    speakToken += 1;
    speakingCount = 0;
    if (activeSynth && typeof activeSynth.cancel === "function") {
      try { activeSynth.cancel(); } catch {}
    }
  }

  function speakReply(text) {
    const sentences = splitSentences(text);
    if (sentences.length === 0) {
      if (talking) emitUi(idleState());
      return;
    }
    const replyLang = detectLang(text);
    const voices = activeSynth && typeof activeSynth.getVoices === "function" ? activeSynth.getVoices() : [];
    const chosenVoice = pickBrowserVoice(voices, replyLang);
    if (!activeSynth || typeof activeSynth.speak !== "function" || !ActiveUtterance || !chosenVoice) {
      if (!warnedNoVoiceLangs.has(replyLang)) {
        warnedNoVoiceLangs.add(replyLang);
        const langLabel = replyLang === "zh" ? "Chinese" : "English";
        emitUi("error", `No browser voice for ${langLabel} — showing text only`);
      } else if (talking) {
        emitUi(idleState());
      }
      return;
    }

    const token = ++speakToken;
    speakingCount = sentences.length;
    emitUi("speaking");
    for (const sentence of sentences) {
      const u = new ActiveUtterance(sentence);
      u.lang = chosenVoice.lang || (replyLang === "zh" ? "zh-CN" : "en-US");
      u.voice = chosenVoice;
      const done = () => {
        if (token !== speakToken) return;
        speakingCount = Math.max(0, speakingCount - 1);
        if (speakingCount === 0) {
          if (talking) emitUi(idleState());
          else emitUi("off");
        }
      };
      u.onend = done;
      u.onerror = done;
      activeSynth.speak(u);
    }
  }

  function stop() {
    starting = false;
    talking = false;
    voiceReady = false;
    voiceMuted = false;
    cancelSpeech();
    try { voiceCtrl?.stop?.(); } catch {}
    emitUi("off");
  }

  async function start() {
    if (talking || starting || closed) return;
    if (typeof beforeStart === "function") {
      starting = true;
      let ok;
      try {
        ok = await beforeStart();
      } finally {
        const aborted = !starting || closed;
        starting = false;
        if (aborted) return;
      }
      if (ok === false) return;
    }
    if (talking || closed) return;
    talking = true;
    voiceReady = false;
    voiceMuted = false;
    emitUi("starting");

    if (!voiceCtrl) {
      voiceCtrl = makeVoice({
        lang: "auto",
        ...voiceOpts,
        speechSynthesis: activeSynth,
        SpeechSynthesisUtterance: ActiveUtterance,
        onState: (nextState, reason) => {
          if (closed) return;
          if (nextState === "error") {
            talking = false;
            voiceReady = false;
            voiceMuted = false;
            cancelSpeech();
            emitUi("error", reason);
            return;
          }
          if (!talking) return;
          if (nextState === "off") {
            stop();
            return;
          }
          if (nextState !== "starting") voiceReady = true;
          if (nextState === "muted") voiceMuted = true;
          else if (nextState === "listening") voiceMuted = false;
          if (speakingCount > 0 && (nextState === "listening" || nextState === "muted")) return;
          emitUi(nextState, reason);
        },
        onError: (err) => {
          if (closed) return;
          if (err?.code === "E_BUSY") {
            talking = false;
            voiceReady = false;
            voiceMuted = false;
            cancelSpeech();
            emitUi("error", TALK_BUSY_ERROR);
            return;
          }
          if (talking && err?.message) emitUi("error", err.message);
        },
        onTranscript: (text) => {
          if (!talking || closed) return;
          const raw = String(text ?? "").trim();
          if (!raw) {
            emitUi(idleState());
            return;
          }
          let out = raw;
          if (typeof beforeSend === "function") {
            try { out = beforeSend(out); } catch {}
          }
          if (typeof voiceCtrl?.beforeSend === "function") {
            try { out = voiceCtrl.beforeSend(out); } catch {}
          }
          const finalText = String(out ?? "").trim();
          if (!finalText) {
            emitUi(idleState());
            return;
          }
          submit?.(finalText);
        },
      });
    }
    await voiceCtrl.start();
  }

  function toggle() {
    if (talking || starting) {
      stop();
      return;
    }
    return start();
  }

  function mute(on) {
    if (!talking || !voiceCtrl) return;
    voiceMuted = on === undefined ? !voiceMuted : Boolean(on);
    const before = uiSeq;
    voiceCtrl.mute(voiceMuted);
    if (uiSeq === before) {
      if (!voiceReady) emitUi("starting");
      else if (speakingCount > 0) emitUi("speaking");
      else emitUi(voiceMuted ? "muted" : "listening");
    } else if (speakingCount > 0) {
      emitUi("speaking");
    }
  }

  async function loadStatus() {
    if (typeof fetchStatus !== "function") {
      return { available: false, reason: "Voice is not available" };
    }
    try {
      const res = await fetchStatus();
      const data = res && typeof res.json === "function"
        ? (res.ok ? await res.json().catch(() => null) : null)
        : res;
      if (data?.available) {
        return { available: true, reason: "" };
      }
      return { available: false, reason: String(data?.reason || "Voice is not available") };
    } catch {
      return { available: false, reason: "Voice is not available" };
    }
  }

  function close() {
    closed = true;
    stop();
  }

  return {
    start,
    stop,
    toggle,
    mute,
    speakReply,
    loadStatus,
    close,
    get talking() {
      return talking;
    },
    onReply: (text) => { try { voiceCtrl?.onReply?.(text); } catch {} },
    onAgentBusy: (busy) => { try { voiceCtrl?.onAgentBusy?.(busy); } catch {} },
    onToolStatus: (name) => { try { voiceCtrl?.onToolStatus?.(name); } catch {} },
    onAnnouncement: (text) => { try { voiceCtrl?.onAnnouncement?.(text); } catch {} },
  };
}
