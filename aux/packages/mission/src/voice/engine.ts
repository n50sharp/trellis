// R77 (v0.11.2): the voice engine: SenseVoice speech-to-text, run by sherpa-onnx inside a worker thread so the aux
// event loop never blocks. R90 (v0.11.2): listen-only; the Kokoro speaking model left the pack, spoken replies use the
// browser voice.
// Specification references:
// - CHANGELOG.md R77 (owner: speech in and voice out in Agent Chat, free and CPU-only, English and Chinese), R90 (drop Kokoro)
// - docs/research/voice-chat-options.md (stack: SenseVoiceSmall by sherpa-onnx on the node)
//
// Nothing here imports sherpa-onnx by package name. The engine build is a FILE in the machine's voice pack folder
// (see assets.ts) and engine_worker.ts loads it from there with createRequire. Pack missing -> E_VOICE_OFF.
//
// This file is the main-thread side: a one-job-at-a-time queue in front of the worker, plus the pure helpers the worker
// shares (PCM conversion). Message protocol (main -> worker, worker -> main):
//   init   {type:"init", dir, numThreads}            -> {type:"ready"} | {type:"fatal", message}
//   stt    {type:"stt", id, pcm: Int16Array 16 kHz}   -> {type:"stt_result", id, text, lang, ms} | {type:"error", id, message}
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

export interface VoiceEngine {
  stt(pcm16k: Int16Array): Promise<SttResult>;
  close(): Promise<void>;
}

export interface CreateVoiceEngineOptions {
  numThreads?: number;
  /** The worker module to run. Tests pass a fake that speaks the same protocol; the default is engine_worker.ts. */
  workerUrl?: URL;
}

export function voiceOffError(): Error & { code: string } {
  return Object.assign(new Error(VOICE_OFF_MESSAGE), { code: "E_VOICE_OFF" });
}

/** True when every engine and SenseVoice file of the pack is in `dir` (names only; assets.verify hashes them). */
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

// ---- helper shared with the worker -------------------------------------------------------------------------------

export function int16ToFloat32(pcm: Int16Array): Float32Array {
  const out = new Float32Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i]! / 32768;
  return out;
}

// ---- main-thread engine -------------------------------------------------------------------------------------------

type WorkerMsg =
  | { type: "ready" }
  | { type: "fatal"; message: string }
  | { type: "stt_result"; id: number; text: string; lang: string; ms: number }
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
    async close() {
      if (closed) return;
      closed = true;
      killAll(CLOSED());
      await worker.terminate();
    },
  };
}
