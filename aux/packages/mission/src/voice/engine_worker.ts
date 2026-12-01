// R77 (v0.11.2): the voice engine's worker thread. Loads the sherpa-onnx WebAssembly build FROM THE VOICE PACK FOLDER
// (createRequire on the pack's own file; never imported by package name), builds a SenseVoice recognizer once, then serves the requests engine.ts sends, one at a time. See engine.ts for the message protocol.
// Specification references:
// - CHANGELOG.md R77; docs/research/voice-chat-options.md (SenseVoiceSmall by sherpa-onnx); R90 dropped the Kokoro speaker (listen-only)
import { createRequire } from "node:module";
import path from "node:path";
import { parentPort } from "node:worker_threads";
import { VOICE_FILES } from "./assets.ts";
import { int16ToFloat32 } from "./engine.ts";

const port = parentPort;
if (!port) throw new Error("engine_worker.ts must run inside a worker thread");

interface Recognizer {
  createStream(): { acceptWaveform(rate: number, samples: Float32Array): void; free(): void };
  decode(stream: unknown): void;
  getResult(stream: unknown): { text?: string; lang?: string };
  free(): void;
}
let recognizer: Recognizer | null = null;

function packPath(dir: string, group: string, ...rest: string[]): string {
  const spec = VOICE_FILES.find((f) => f.group === group);
  if (!spec) throw new Error(`voice pack has no ${group} entry`);
  return path.join(dir, ...spec.relPath.split("/"), ...rest);
}

function load(dir: string, numThreads: number): void {
  const enginePath = packPath(dir, "engine", "index.js");
  const sherpa = createRequire(enginePath)(enginePath);
  const sttDir = (f: string) => packPath(dir, "stt", f);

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
      case "close":
        recognizer?.free();
        process.exit(0);
    }
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (msg.type === "init") port!.postMessage({ type: "fatal", message });
    else port!.postMessage({ type: "error", id: msg.id, message });
  }
});
