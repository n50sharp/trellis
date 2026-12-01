// R77 (v0.11.2): the voice WebSocket protocol, exactly as written in cards vserve, vclient and vchat.
// Path /mission/api/voice, subprotocol trellis-voice.v1, JSON text frames only. Audio travels as base64 of little-endian
// mono Int16: the page sends 16 kHz, the node answers 24 kHz.
//
//   page -> node  {t:'hello', lang:'auto'|'en'|'zh'}
//                 {t:'utt', id, rate:16000, pcm16}      one utterance, at most 30 s
//                 {t:'say', id, text, lang?}            one sentence, at most 400 characters; spoken in arrival order
//                 {t:'interrupt'}                       drop every queued say and stop the running one
//                 {t:'bye'}
//   node -> page  {t:'ready', stt, tts, langs}
//                 {t:'text', id, text, lang, ms}
//                 {t:'pcm', id, seq, rate:24000, pcm16, last}
//                 {t:'said', id, ms}
//                 {t:'error', code, message, id?}       message is one plain line, never engine text

export const VOICE_WS_PATH = "/mission/api/voice";
export const VOICE_STATUS_PATH = "/mission/api/voice/status";
export const VOICE_ASSETS_PREFIX = "/mission/api/voice/assets/";
export const VOICE_SUBPROTOCOL = "trellis-voice.v1";

export const VOICE_LANGS = ["en", "zh"] as const;
export type VoiceLang = (typeof VOICE_LANGS)[number];
export type HelloLang = "auto" | VoiceLang;

export const STT_RATE = 16000;
export const TTS_RATE = 24000;
/** Longest utterance the page may send, in seconds. */
export const MAX_UTT_SECONDS = 30;
export const MAX_UTT_SAMPLES = STT_RATE * MAX_UTT_SECONDS;
/** Longest sentence the page may ask the node to speak, in characters. */
export const MAX_SAY_CHARS = 400;
/** Open voice connections one node allows at once. */
export const MAX_VOICE_CONNECTIONS = 2;
/** The engine is closed this long after the last voice connection ended. */
export const ENGINE_IDLE_MS = 10 * 60 * 1000;

export const VOICE_ERROR_CODES = ["E_VOICE_OFF", "E_TOO_LONG", "E_BAD_FRAME", "E_BUSY", "E_ENGINE", "E_UNAUTHENTICATED"] as const;
export type VoiceErrorCode = (typeof VOICE_ERROR_CODES)[number];

export type VoiceId = string | number;

export type PageFrame =
  | { t: "hello"; lang: HelloLang }
  | { t: "utt"; id: VoiceId; rate: 16000; pcm16: string }
  | { t: "say"; id: VoiceId; text: string; lang?: VoiceLang }
  | { t: "interrupt" }
  | { t: "bye" };

export type NodeFrame =
  | { t: "ready"; stt: boolean; tts: boolean; langs: VoiceLang[] }
  | { t: "text"; id: VoiceId; text: string; lang: string; ms: number }
  | { t: "pcm"; id: VoiceId; seq: number; rate: 24000; pcm16: string; last: boolean }
  | { t: "said"; id: VoiceId; ms: number }
  | { t: "error"; code: VoiceErrorCode; message: string; id?: VoiceId };

/** Plain-words messages, one line each. Engine text never reaches the page. */
export const VOICE_MESSAGES: Record<VoiceErrorCode, string> = {
  E_VOICE_OFF: "Voice is not set up on this machine.",
  E_TOO_LONG: "That was too long to handle in one piece.",
  E_BAD_FRAME: "The voice message was not understood.",
  E_BUSY: "Voice is busy right now. Try again in a moment.",
  E_ENGINE: "The voice engine could not do that. Try again.",
  E_UNAUTHENTICATED: "Sign in to use voice.",
};

export type ParsedFrame = { ok: true; frame: PageFrame } | { ok: false; id?: VoiceId; message?: string };

function idOf(v: unknown): VoiceId | undefined {
  if (typeof v === "string" && v.length > 0 && v.length <= 64) return v;
  if (typeof v === "number" && Number.isFinite(v)) return v;
  return undefined;
}

/** Reads one text frame from the page. Anything that is not exactly one of the five frames is not ok. */
export function parsePageFrame(text: string): ParsedFrame {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { ok: false };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { ok: false };
  const o = v as Record<string, unknown>;
  const id = idOf(o.id);
  switch (o.t) {
    case "hello":
      if (o.lang === "auto" || o.lang === "en" || o.lang === "zh") return { ok: true, frame: { t: "hello", lang: o.lang } };
      return { ok: false };
    case "interrupt":
      return { ok: true, frame: { t: "interrupt" } };
    case "bye":
      return { ok: true, frame: { t: "bye" } };
    case "utt":
      if (id === undefined || o.rate !== STT_RATE || typeof o.pcm16 !== "string") return { ok: false, ...(id !== undefined ? { id } : {}) };
      return { ok: true, frame: { t: "utt", id, rate: STT_RATE, pcm16: o.pcm16 } };
    case "say": {
      if (id === undefined || typeof o.text !== "string") return { ok: false, ...(id !== undefined ? { id } : {}) };
      if (o.lang !== undefined && o.lang !== "en" && o.lang !== "zh") return { ok: false, id };
      return { ok: true, frame: { t: "say", id, text: o.text, ...(o.lang ? { lang: o.lang as VoiceLang } : {}) } };
    }
    default:
      return { ok: false };
  }
}

/** Little-endian mono Int16 as base64. */
export function pcmToBase64(pcm: Int16Array): string {
  const b = Buffer.alloc(pcm.length * 2);
  for (let i = 0; i < pcm.length; i++) b.writeInt16LE(pcm[i]!, i * 2);
  return b.toString("base64");
}

/** Base64 of little-endian mono Int16 -> samples; null when the text is not base64 or has an odd byte count. */
export function pcmFromBase64(b64: string): Int16Array | null {
  if (b64.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) return null;
  const b = Buffer.from(b64, "base64");
  if (b.length % 2 !== 0) return null;
  const out = new Int16Array(b.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(i * 2);
  return out;
}
