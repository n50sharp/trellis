// The voice pack: pinned engine, speech models and browser files (size + SHA-256), where they live,
// and whether they are all there. Copies the MiniLM pattern in auxiliary/packages/memory/src/model-files.ts (manifest list +
// a `manifest` command line mode read by scripts/fetch-voice.sh).
// Specification references:
// - the owner's decision (speech in and voice out in Agent Chat, free and CPU-only, English and Chinese)
// - docs/research/voice-chat-options.md (stack: Silero VAD in the browser, SenseVoiceSmall by sherpa-onnx on the node; dropped the Kokoro speaker)
//
// No npm dependency: nothing here (or anywhere) imports sherpa-onnx, vad-web or onnxruntime-web by package name and no
// package.json lists them. They are FILES in the machine's voice folder, loaded from that folder at run time by later cards.
// A pinned entry that is an archive is unpacked by fetch-voice.sh into the folder named by relPath, keeping only `keep`,
// and leaves PIN_MARKER (`<sha256> <size>` of the archive) so a later check knows which pin the folder came from.

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export type VoiceGroup = "engine" | "stt" | "web";

export interface VoiceArchive {
  kind: "tgz" | "tar.bz2";
  /** Paths inside the archive's single top folder to keep; a trailing "/" means a whole folder. */
  keep: readonly string[];
}

export interface VoiceFileSpec {
  group: VoiceGroup;
  /** Plain file: the file's path in the voice folder. Archive: the folder the kept files are unpacked into. */
  relPath: string;
  url: string;
  /** Bytes of the downloaded file (the archive itself for archive pins). */
  size: number;
  sha256: string;
  licence: string;
  archive?: VoiceArchive;
}

/** Name of the file fetch-voice.sh writes in an unpacked archive folder: `<sha256> <size>` of the archive. */
export const PIN_MARKER = ".voice-pin";

const GH = "https://github.com/k2-fsa/sherpa-onnx/releases/download";

export const VOICE_FILES: readonly VoiceFileSpec[] = Object.freeze([
  {
    // sherpa-onnx WebAssembly build for Node. 2.0.3 is the newest version whose Node API has both
    // SenseVoice offline recognition (sherpa-onnx-asr.js). The pinned file is unchanged, so its other
    // modules stay in the kept list (dropped only the Kokoro speaking model).
    group: "engine",
    relPath: "engine/sherpa-onnx-2.0.3",
    url: "https://registry.npmjs.org/sherpa-onnx/-/sherpa-onnx-2.0.3.tgz",
    size: 4478374,
    sha256: "9937fb87a9c18f62bc9f1d2916ce652bdc90dfe25bbe9425e1147e88de0b5eb3",
    licence: "Apache-2.0",
    archive: {
      kind: "tgz",
      keep: [
        "index.js",
        "package.json",
        "README.md",
        "sherpa-onnx-asr.js",
        "sherpa-onnx-forced-aligner.js",
        "sherpa-onnx-kws.js",
        "sherpa-onnx-punctuation.js",
        "sherpa-onnx-speaker-diarization.js",
        "sherpa-onnx-speech-enhancement.js",
        "sherpa-onnx-tts.js",
        "sherpa-onnx-vad.js",
        "sherpa-onnx-wasm-nodejs.js",
        "sherpa-onnx-wasm-nodejs.wasm",
        "sherpa-onnx-wave.js",
      ],
    },
  },
  {
    // SenseVoiceSmall int8: Chinese, English, Japanese, Korean, Cantonese.
    group: "stt",
    relPath: "stt/sense-voice-zh-en-ja-ko-yue-int8-2024-07-17",
    url: `${GH}/asr-models/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2`,
    size: 163002883,
    sha256: "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e",
    licence: "FunASR Model License v1.1 (commercial use allowed with attribution)",
    archive: { kind: "tar.bz2", keep: ["model.int8.onnx", "tokens.txt", "LICENSE"] },
  },
  {
    // Browser voice detection: vad-web bundle, its worklet and the Silero VAD v5 model.
    group: "web",
    relPath: "web/vad-web-0.0.31",
    url: "https://registry.npmjs.org/@ricky0123/vad-web/-/vad-web-0.0.31.tgz",
    size: 5471324,
    sha256: "d1a211cf1a2ed26297da52cc08de79e75d79838a274bfc6de546feb1f828c940",
    licence: "ISC (vad-web); Silero VAD model MIT",
    archive: {
      kind: "tgz",
      keep: [
        "dist/bundle.min.js",
        "dist/bundle.min.js.LICENSE.txt",
        "dist/vad.worklet.bundle.min.js",
        "dist/silero_vad_v5.onnx",
      ],
    },
  },
  {
    // The WebAssembly runtime that vad-web 0.0.31's bundle loads (its bundle is ONNX Runtime Web 1.22.0), CPU build.
    group: "web",
    relPath: "web/onnxruntime-web-1.22.0",
    url: "https://registry.npmjs.org/onnxruntime-web/-/onnxruntime-web-1.22.0.tgz",
    size: 20387966,
    sha256: "e293551f9d36d003e293d0f2937fee7b3dfdcef76d71d1449b55e2d4157c7aea",
    licence: "MIT",
    archive: { kind: "tgz", keep: ["dist/ort-wasm-simd-threaded.mjs", "dist/ort-wasm-simd-threaded.wasm"] },
  },
]);

const DEFAULT_LINUX_AUX_STATE = "/var/lib/trellis/auxiliary/state";
const OLD_LINUX_AUX_STATE = "/var/lib/trellis/aux/state";

/** What a test gives in place of this machine: the system and what is on disk. */
export interface DefaultDirOptions {
  platform?: NodeJS.Platform;
  exists?: (p: string) => boolean;
  holdsFile?: (dir: string) => boolean;
}

/** Whether `dir` holds a file, at any depth. A missing folder holds none, and neither does one with only empty folders. */
function holdsFile(dir: string): boolean {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    return entries.some((e) => !e.isDirectory()) || entries.some((e) => holdsFile(path.join(dir, e.name)));
  } catch {
    return false;
  }
}

/**
 * The aux state dir, by the same rules as resolvePlatformStateDir in memory/src/model-files.ts: env, else
 * the new folder when it holds a file, else the old one when it exists, else the new one.
 */
function auxStateDir(env: NodeJS.ProcessEnv, o: DefaultDirOptions): string {
  const fromEnv = env.TRELLIS_AUX_STATE?.trim();
  if (fromEnv) return fromEnv;
  const programData = env.ProgramData?.trim() || "C:\\ProgramData";
  const [now, old] =
    (o.platform ?? process.platform) === "win32"
      ? [path.join(programData, "Trellis", "auxstate"), path.join(programData, "Trellis", "aux", "state")]
      : [DEFAULT_LINUX_AUX_STATE, OLD_LINUX_AUX_STATE];
  return !(o.holdsFile ?? holdsFile)(now) && (o.exists ?? fs.existsSync)(old) ? old : now;
}

/** The machine's voice pack folder: TRELLIS_VOICE_DIR, else <aux state dir>/voice. */
export function resolveVoiceDir(env: NodeJS.ProcessEnv = process.env, o: DefaultDirOptions = {}): string {
  const explicit = env.TRELLIS_VOICE_DIR?.trim();
  if (explicit) return explicit;
  return path.join(auxStateDir(env, o), "voice");
}

/**
 * One TSV line per pin: group, relPath, size, sha256, url, archive kind ("-" for a plain file), kept paths joined with
 * commas ("-" for a plain file). No field is empty, so bash `read` with a tab separator keeps every column.
 * With a base url the file name of each pin is fetched from there (a mirror or a test folder).
 */
export function voiceManifest(baseUrl?: string, files: readonly VoiceFileSpec[] = VOICE_FILES): string[] {
  return files.map((f) => {
    const url = baseUrl ? `${baseUrl.replace(/\/+$/, "")}/${path.posix.basename(new URL(f.url).pathname)}` : f.url;
    return [f.group, f.relPath, f.size, f.sha256, url, f.archive?.kind ?? "-", f.archive ? f.archive.keep.join(",") : "-"].join("\t");
  });
}

export interface VoiceStatus {
  /** Everything needed for voice in Agent Chat is present. */
  available: boolean;
  engine: boolean;
  stt: boolean;
  /** Always false: the pack has no speaking model; spoken replies use the browser voice. */
  tts: boolean;
  web: boolean;
  /** Pinned entries (or kept files inside an archive folder) that are absent or the wrong size. */
  missing: string[];
}

function fileSize(p: string): number | null {
  try {
    const st = fs.statSync(p);
    return st.isFile() ? st.size : null;
  } catch {
    return null;
  }
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readMarker(dir: string): { sha256: string; size: number } | null {
  try {
    const m = /^([0-9a-f]{64}) (\d+)\s*$/.exec(fs.readFileSync(path.join(dir, PIN_MARKER), "utf8"));
    return m ? { sha256: m[1]!, size: Number(m[2]) } : null;
  } catch {
    return null;
  }
}

/** Paths (relative to the voice folder) that are not in place for one pin; empty when it is present. */
function missingFor(dir: string, f: VoiceFileSpec): string[] {
  if (!f.archive) {
    return fileSize(path.join(dir, ...f.relPath.split("/"))) === f.size ? [] : [f.relPath];
  }
  const root = path.join(dir, ...f.relPath.split("/"));
  const marker = readMarker(root);
  if (!marker || marker.sha256 !== f.sha256 || marker.size !== f.size) return [f.relPath];
  const out: string[] = [];
  for (const k of f.archive.keep) {
    const p = path.join(root, ...k.split("/").filter(Boolean));
    const there = k.endsWith("/") ? isDir(p) : (fileSize(p) ?? 0) > 0;
    if (!there) out.push(`${f.relPath}/${k}`);
  }
  return out;
}

/** What is in the voice folder, from each pinned file's presence and size (no hashing; see verify). */
export function voiceStatus(dir: string, files: readonly VoiceFileSpec[] = VOICE_FILES): VoiceStatus {
  const missing: string[] = [];
  const bad = new Set<VoiceGroup>();
  for (const f of files) {
    const m = missingFor(dir, f);
    if (m.length) {
      missing.push(...m);
      bad.add(f.group);
    }
  }
  const has = (g: VoiceGroup) => files.some((f) => f.group === g) && !bad.has(g);
  const s = { engine: has("engine"), stt: has("stt"), web: has("web") };
  return { available: s.engine && s.stt && s.web, ...s, tts: false, missing };
}

export interface VoiceVerifyResult {
  ok: boolean;
  problems: string[];
}

function sha256File(p: string): string {
  const h = crypto.createHash("sha256");
  const fd = fs.openSync(p, "r");
  try {
    const buf = Buffer.allocUnsafe(1 << 20);
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, null);
      if (n === 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

/**
 * On-demand check (never run per request): plain files are hashed and must match size + sha256; an archive folder must
 * carry the marker of exactly this pin and hold every kept file (the archive itself is gone after unpacking, so the
 * marker is what ties the folder to the verified download).
 */
export function verify(dir: string, files: readonly VoiceFileSpec[] = VOICE_FILES): VoiceVerifyResult {
  const problems: string[] = [];
  for (const f of files) {
    if (!f.archive) {
      const p = path.join(dir, ...f.relPath.split("/"));
      const size = fileSize(p);
      if (size === null) problems.push(`${f.relPath}: missing`);
      else if (size !== f.size) problems.push(`${f.relPath}: wrong size (expected ${f.size}, got ${size})`);
      else {
        const actual = sha256File(p);
        if (actual !== f.sha256) problems.push(`${f.relPath}: sha256 mismatch (expected ${f.sha256}, got ${actual})`);
      }
      continue;
    }
    for (const m of missingFor(dir, f)) problems.push(`${m}: missing or not from the pinned download`);
  }
  return { ok: problems.length === 0, problems };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "manifest") {
  process.stdout.write(voiceManifest(process.argv[3]).join("\n") + "\n");
}
