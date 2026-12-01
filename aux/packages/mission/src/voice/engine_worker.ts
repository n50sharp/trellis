// R77 (v0.11.2): the voice engine's worker thread. Loads the sherpa-onnx WebAssembly build FROM THE VOICE PACK FOLDER
// (createRequire on the pack's own file; never imported by package name), builds a SenseVoice recognizer and a Kokoro
// speaker once, then serves the requests engine.ts sends, one at a time. See engine.ts for the message protocol.
// Specification references:
// - CHANGELOG.md R77; docs/research/voice-chat-options.md (SenseVoiceSmall + Kokoro by sherpa-onnx)
import { createRequire } from "node:module";
import path from "node:path";
import { parentPort } from "node:worker_threads";
import { VOICE_FILES } from "./assets.ts";
import { chooseVoice, float32ToInt16, int16ToFloat32, KOKORO_VOICES, splitSentences } from "./engine.ts";

const port = parentPort;
if (!port) throw new Error("engine_worker.ts must run inside a worker thread");

interface Recognizer {
  createStream(): { acceptWaveform(rate: number, samples: Float32Array): void; free(): void };
  decode(stream: unknown): void;
  getResult(stream: unknown): { text?: string; lang?: string };
  free(): void;
}
interface Speaker {
  sampleRate: number;
  numSpeakers: number;
  generate(cfg: { text: string; sid: number; speed: number }): { samples: Float32Array; sampleRate: number };
  free(): void;
}

let recognizer: Recognizer | null = null;
let speaker: Speaker | null = null;
let voices = { ...KOKORO_VOICES };

function packPath(dir: string, group: string, ...rest: string[]): string {
  const spec = VOICE_FILES.find((f) => f.group === group);
  if (!spec) throw new Error(`voice pack has no ${group} entry`);
  return path.join(dir, ...spec.relPath.split("/"), ...rest);
}

function load(dir: string, numThreads: number): void {
  const enginePath = packPath(dir, "engine", "index.js");
  const sherpa = createRequire(enginePath)(enginePath);
  const sttDir = (f: string) => packPath(dir, "stt", f);
  const ttsDir = (f: string) => packPath(dir, "tts", f);

  recognizer = sherpa.createOfflineRecognizer({
    featConfig: { sampleRate: 16000, featureDim: 80 },
    modelConfig: {
      senseVoice: { model: sttDir("model.int8.onnx"), language: "", useInverseTextNormalization: 1 },
      tokens: sttDir("tokens.txt"),
      numThreads,
      provider: "cpu",
      debug: 0,
    },
  }) as Recognizer;

  speaker = sherpa.createOfflineTts({
    offlineTtsModelConfig: {
      offlineTtsKokoroModelConfig: {
        model: ttsDir("model.int8.onnx"),
        voices: ttsDir("voices.bin"),
        tokens: ttsDir("tokens.txt"),
        // Chinese and English together: the multi-lang lexicon is what lets one sentence mix both.
        lexicon: `${ttsDir("lexicon-us-en.txt")},${ttsDir("lexicon-zh.txt")}`,
        dataDir: "",
        lengthScale: 1.0,
        lang: "",
      },
      numThreads,
      debug: 0,
      provider: "cpu",
    },
    ruleFsts: [ttsDir("phone-zh.fst"), ttsDir("date-zh.fst"), ttsDir("number-zh.fst")].join(","),
    ruleFars: "",
    maxNumSentences: 1,
  }) as Speaker;
}

/** SenseVoice names the language like "<|en|>"; keep just "en". */
function cleanLang(raw: string | undefined): string {
  return (raw ?? "").replace(/[<|>]/g, "").trim();
}

function stt(id: number, pcm: Int16Array): void {
  if (!recognizer) throw new Error("speech recognizer is not loaded");
  const t0 = performance.now();
  const stream = recognizer.createStream();
  try {
    stream.acceptWaveform(16000, int16ToFloat32(pcm));
    recognizer.decode(stream);
    const r = recognizer.getResult(stream);
    port!.postMessage({
      type: "stt_result",
      id,
      text: (r.text ?? "").trim(),
      lang: cleanLang(r.lang),
      ms: Math.round(performance.now() - t0),
    });
  } finally {
    stream.free();
  }
}

function tts(id: number, text: string, lang: string | undefined, v: { en: number; zh: number } | undefined): void {
  if (!speaker) throw new Error("speech maker is not loaded");
  const t0 = performance.now();
  const ids = v ?? voices;
  const sentences = splitSentences(text);
  if (sentences.length === 0) {
    port!.postMessage({ type: "tts_chunk", id, pcm: new Int16Array(0), last: true });
    port!.postMessage({ type: "tts_done", id, first_audio_ms: 0, ms: 0 });
    return;
  }
  let first = -1;
  for (let i = 0; i < sentences.length; i++) {
    const sid = Math.min(ids[chooseVoice(sentences[i]!, lang)], Math.max(0, speaker.numSpeakers - 1));
    const audio = speaker.generate({ text: sentences[i]!, sid, speed: 1.0 });
    const pcm = float32ToInt16(audio.samples);
    if (first < 0) first = Math.round(performance.now() - t0);
    port!.postMessage({ type: "tts_chunk", id, pcm, last: i === sentences.length - 1 }, [pcm.buffer]);
  }
  port!.postMessage({ type: "tts_done", id, first_audio_ms: first, ms: Math.round(performance.now() - t0) });
}

port.on("message", (msg: { type: string; [k: string]: unknown }) => {
  try {
    switch (msg.type) {
      case "init":
        load(msg.dir as string, (msg.numThreads as number) ?? 2);
        port!.postMessage({ type: "ready" });
        break;
      case "stt":
        stt(msg.id as number, msg.pcm as Int16Array);
        break;
      case "tts":
        tts(msg.id as number, msg.text as string, msg.lang as string | undefined, msg.voices as { en: number; zh: number } | undefined);
        break;
      case "close":
        recognizer?.free();
        speaker?.free();
        process.exit(0);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (msg.type === "init") port!.postMessage({ type: "fatal", message });
    else port!.postMessage({ type: "error", id: msg.id, message });
  }
});
