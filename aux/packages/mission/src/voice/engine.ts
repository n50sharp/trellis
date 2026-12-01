// R77 (v0.11.2): the voice engine: SenseVoice speech-to-text and Kokoro text-to-speech, run by sherpa-onnx inside a
// worker thread so the aux event loop never blocks.
// Specification references:
// - CHANGELOG.md R77 (owner: speech in and voice out in Agent Chat, free and CPU-only, English and Chinese)
// - docs/research/voice-chat-options.md (stack: SenseVoiceSmall + Kokoro by sherpa-onnx on the node)
//
// Nothing here imports sherpa-onnx by package name. The engine build is a FILE in the machine's voice pack folder
// (see assets.ts) and engine_worker.ts loads it from there with createRequire. Pack missing -> E_VOICE_OFF.
//
// This file is the main-thread side: a one-job-at-a-time queue in front of the worker, plus the pure helpers the worker
// shares (sentence splitting, voice choice, PCM conversion). Message protocol (main -> worker, worker -> main):
//   init   {type:"init", dir, numThreads}            -> {type:"ready"} | {type:"fatal", message}
//   stt    {type:"stt", id, pcm: Int16Array 16 kHz}   -> {type:"stt_result", id, text, lang, ms} | {type:"error", id, message}
//   tts    {type:"tts", id, text, lang?, voices?}     -> {type:"tts_chunk", id, pcm: Int16Array 24 kHz, last}* then
//                                                        {type:"tts_done", id, first_audio_ms, ms} | {type:"error", id, message}
//   close  {type:"close"}

import fs from "node:fs";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { VOICE_FILES } from "./assets.ts";

export const VOICE_OFF_MESSAGE = "voice pack not installed on this machine";

export interface SttResult {
  text: string;
  /** Language SenseVoice heard, like "en" or "zh"; empty when it did not say. */
  lang: string;
  ms: number;
}

export interface TtsOptions {
  /** "en" or "zh". Left out, each sentence picks its own voice from its letters (any Chinese character -> zh). */
  lang?: string;
  /** Called with each sentence's audio (24 kHz, 16-bit) as soon as it is ready; `last` is true on the final chunk. */
  onChunk(pcm24k: Int16Array, last: boolean): void;
}

export interface TtsResult {
  first_audio_ms: number;
  ms: number;
}

export interface VoiceEngine {
  stt(pcm16k: Int16Array): Promise<SttResult>;
  tts(text: string, opts: TtsOptions): Promise<TtsResult>;
  close(): Promise<void>;
}

export interface CreateVoiceEngineOptions {
  numThreads?: number;
  /** The worker module to run. Tests pass a fake that speaks the same protocol; the default is engine_worker.ts. */
  workerUrl?: URL;
}

/** Kokoro multi-lang v1.0 speaker ids in the pack's voices.bin: af_heart (English) and zf_xiaoxiao (Chinese). */
export const KOKORO_VOICES = Object.freeze({ en: 3, zh: 47 });

export function voiceOffError(): Error & { code: string } {
  return Object.assign(new Error(VOICE_OFF_MESSAGE), { code: "E_VOICE_OFF" });
}

/** True when every engine, SenseVoice and Kokoro file of the pack is in `dir` (names only; assets.verify hashes them). */
export function enginePackReady(dir: string): boolean {
  for (const f of VOICE_FILES) {
    if (f.group === "web" || !f.archive) continue;
    const root = path.join(dir, ...f.relPath.split("/"));
    for (const k of f.archive.keep) {
      if (!fs.existsSync(path.join(root, ...k.split("/").filter(Boolean)))) return false;
    }
  }
  return true;
}

// ---- helpers shared with the worker -------------------------------------------------------------------------------

const MAX_PIECE = 200;
const CJK = /[㐀-鿿豈-﫿]/;
const CJK_END = "。！？；…";
const CLOSERS = "\"'”’）)」』】";

/** The voice to use for one sentence: an explicit language wins, else Chinese when the text has a Chinese character. */
export function chooseVoice(text: string, lang?: string): "en" | "zh" {
  const l = (lang ?? "").toLowerCase();
  if (l.startsWith("zh") || l === "yue" || l === "cmn") return "zh";
  if (l.startsWith("en")) return "en";
  return CJK.test(text) ? "zh" : "en";
}

function cutLong(piece: string): string[] {
  const out: string[] = [];
  let rest = piece.trim();
  while (rest.length > MAX_PIECE) {
    const window = rest.slice(0, MAX_PIECE);
    let cut = Math.max(window.lastIndexOf(", "), window.lastIndexOf("，"), window.lastIndexOf("、"), window.lastIndexOf(","));
    if (cut < MAX_PIECE / 2) cut = Math.max(cut, window.lastIndexOf(" "));
    if (cut < MAX_PIECE / 4) cut = MAX_PIECE - 1; // no good place: a hard cut (run of Chinese with no comma)
    out.push(rest.slice(0, cut + 1).trim());
    rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/** Split text into sentences for speaking one at a time: . ! ? (then a space or the end), 。！？；, and new lines. */
export function splitSentences(text: string): string[] {
  const pieces: string[] = [];
  let buf = "";
  const flush = () => {
    const t = buf.trim();
    if (t) pieces.push(t);
    buf = "";
  };
  const chars = Array.from(text);
  for (let i = 0; i < chars.length; i++) {
    const c = chars[i]!;
    if (c === "\n" || c === "\r") {
      flush();
      continue;
    }
    buf += c;
    const asciiEnd = c === "." || c === "!" || c === "?";
    const cjkEnd = CJK_END.includes(c);
    if (!asciiEnd && !cjkEnd) continue;
    if (asciiEnd) {
      let j = i + 1;
      while (j < chars.length && ".!?".includes(chars[j]!)) buf += chars[j++];
      while (j < chars.length && CLOSERS.includes(chars[j]!)) buf += chars[j++];
      const next = chars[j];
      if (next !== undefined && !/\s/.test(next) && !CJK.test(next)) {
        i = j - 1; // "3.50", "e.g.x": the dot is inside a word or number
        continue;
      }
      i = j - 1;
    } else {
      let j = i + 1;
      while (j < chars.length && (CJK_END.includes(chars[j]!) || CLOSERS.includes(chars[j]!))) buf += chars[j++];
      i = j - 1;
    }
    flush();
  }
  flush();
  return pieces.flatMap(cutLong);
}

export function int16ToFloat32(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i]! / 32768;
  return out;
}

export function float32ToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const v = Math.max(-1, Math.min(1, samples[i]!));
    out[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
  }
  return out;
}

// ---- main-thread engine -------------------------------------------------------------------------------------------

type WorkerMsg =
  | { type: "ready" }
  | { type: "fatal"; message: string }
  | { type: "stt_result"; id: number; text: string; lang: string; ms: number }
  | { type: "tts_chunk"; id: number; pcm: Int16Array; last: boolean }
  | { type: "tts_done"; id: number; first_audio_ms: number; ms: number }
  | { type: "error"; id: number; message: string };

interface Job {
  /** Called for every worker message with this job's id; returns true when the job is finished. */
  onMessage(msg: WorkerMsg): boolean;
  fail(err: Error): void;
}

const CLOSED = () => new Error("voice engine closed");

export async function createVoiceEngine(dir: string, opts: CreateVoiceEngineOptions = {}): Promise<VoiceEngine> {
  if (!enginePackReady(dir)) throw voiceOffError();
  const numThreads = opts.numThreads ?? 2;
  const workerUrl = opts.workerUrl ?? new URL("./engine_worker.ts", import.meta.url);
  const worker = new Worker(workerUrl);

  let closed = false;
  let dead: Error | null = null;
  let current: { id: number; job: Job } | null = null;
  let nextId = 1;
  let tail: Promise<unknown> = Promise.resolve();
  const waiting = new Set<(err: Error) => void>();

  const killAll = (err: Error) => {
    dead ??= err;
    const c = current;
    current = null;
    c?.job.fail(err);
    for (const w of [...waiting]) w(err);
    waiting.clear();
  };

  await new Promise<void>((resolve, reject) => {
    const onReady = (m: WorkerMsg) => {
      if (m.type === "ready") {
        cleanup();
        resolve();
      } else if (m.type === "fatal") {
        cleanup();
        reject(new Error(m.message));
      }
    };
    const onErr = (e: Error) => {
      cleanup();
      reject(e);
    };
    const onExit = (code: number) => {
      cleanup();
      reject(new Error(`voice engine stopped while starting (code ${code})`));
    };
    const cleanup = () => {
      worker.off("message", onReady);
      worker.off("error", onErr);
      worker.off("exit", onExit);
    };
    worker.on("message", onReady);
    worker.on("error", onErr);
    worker.on("exit", onExit);
    worker.postMessage({ type: "init", dir, numThreads });
  }).catch(async (e) => {
    await worker.terminate();
    throw e;
  });

  worker.on("message", (m: WorkerMsg) => {
    if (!current || !("id" in m) || m.id !== current.id) return;
    const { job } = current;
    if (job.onMessage(m)) current = null;
  });
  worker.on("error", (e) => killAll(new Error(`voice engine stopped: ${e.message}`)));
  worker.on("exit", (code) => killAll(closed ? CLOSED() : new Error(`voice engine stopped (code ${code})`)));

  /** Queue one job behind the ones already waiting; the worker only ever sees one request at a time. */
  function run<T>(start: (id: number, done: { resolve(v: T): void; reject(e: Error): void }) => Job, post: (id: number) => void): Promise<T> {
    if (closed) return Promise.reject(CLOSED());
    if (dead) return Promise.reject(dead);
    const result = new Promise<T>((resolve, reject) => {
      let abort!: (e: Error) => void;
      const turn = tail.then(
        () =>
          new Promise<void>((next) => {
            waiting.delete(abort);
            if (closed || dead) {
              reject(closed ? CLOSED() : dead!);
              next();
              return;
            }
            const id = nextId++;
            const job = start(id, {
              resolve: (v) => (resolve(v), next()),
              reject: (e) => (reject(e), next()),
            });
            current = { id, job };
            post(id);
          }),
      );
      abort = (e) => reject(e);
      waiting.add(abort);
      tail = turn;
    });
    return result;
  }

  return {
    stt(pcm16k) {
      const copy = pcm16k.slice();
      return run<SttResult>(
        (id, done) => ({
          onMessage(m) {
            if (m.type === "stt_result") done.resolve({ text: m.text, lang: m.lang, ms: m.ms });
            else if (m.type === "error") done.reject(new Error(m.message));
            else return false;
            return true;
          },
          fail: done.reject,
        }),
        (id) => worker.postMessage({ type: "stt", id, pcm: copy }, [copy.buffer]),
      );
    },
    tts(text, o) {
      return run<TtsResult>(
        (id, done) => {
          let cbError: Error | null = null;
          return {
            onMessage(m) {
              if (m.type === "tts_chunk") {
                try {
                  o.onChunk(m.pcm, m.last);
                } catch (e) {
                  cbError ??= e instanceof Error ? e : new Error(String(e));
                }
                return false;
              }
              if (m.type === "tts_done") {
                if (cbError) done.reject(cbError);
                else done.resolve({ first_audio_ms: m.first_audio_ms, ms: m.ms });
              } else if (m.type === "error") done.reject(new Error(m.message));
              else return false;
              return true;
            },
            fail: done.reject,
          };
        },
        (id) => worker.postMessage({ type: "tts", id, text, lang: o.lang, voices: KOKORO_VOICES }),
      );
    },
    async close() {
      if (closed) return;
      closed = true;
      killAll(CLOSED());
      await worker.terminate();
    },
  };
}
