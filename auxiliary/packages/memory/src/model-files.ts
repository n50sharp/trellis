// Model file resolution and SHA-256 verification for local embedding models. The download is done at release build
// by scripts/fetch-model.sh, which reads modelManifest below.
// Specification references:
// - docs/spikes/M1-embedding.md §4, §6 (all-MiniLM-L6-v2 Apache-2.0, 384d, int8 ONNX)
// - docs/spec/01-prd.md E03-S02 (offline local model, checksum verified, licence recorded)
// - docs/spec/05-design.md §8 ([memory] embedder, model id, dimension, quantisation)

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_LINUX_AUX_STATE = "/var/lib/trellis/auxiliary/state";
const OLD_LINUX_AUX_STATE = "/var/lib/trellis/aux/state";

export interface ModelFileSpec {
  /** Path relative to the model directory (forward slashes). */
  relPath: string;
  size: number;
  sha256: string;
}

export interface ModelSpec {
  id: string;
  name: string;
  repo: string;
  dim: number;
  quantizer: "int8";
  quantisationLabel: string;
  licence: string;
  weightsRelPath: string;
  tokenizerRelPath: string;
  tokenizerConfigRelPath: string;
  configRelPath: string;
  files: readonly ModelFileSpec[];
}

export const MINILM_SPEC: ModelSpec = Object.freeze({
  id: "all-MiniLM-L6-v2@onnx-int8",
  name: "all-MiniLM-L6-v2",
  repo: "Xenova/all-MiniLM-L6-v2",
  dim: 384,
  quantizer: "int8",
  quantisationLabel: "int8/calibrated-q0.999",
  licence: "Apache-2.0",
  weightsRelPath: "onnx/model_quantized.onnx",
  tokenizerRelPath: "tokenizer.json",
  tokenizerConfigRelPath: "tokenizer_config.json",
  configRelPath: "config.json",
  files: Object.freeze([
    {
      relPath: "onnx/model_quantized.onnx",
      size: 22972370,
      sha256: "afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1",
    },
    {
      relPath: "tokenizer.json",
      size: 711661,
      sha256: "da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0",
    },
    {
      relPath: "tokenizer_config.json",
      size: 366,
      sha256: "9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3",
    },
    {
      relPath: "config.json",
      size: 650,
      sha256: "7135149f7cffa1a573466c6e4d8423ed73b62fd2332c575bf738a0d033f70df7",
    },
  ]),
});

export type ModelErrorCode = "missing" | "corrupt" | "config";

export class ModelFilesError extends Error {
  readonly code: ModelErrorCode;
  readonly filePath?: string;

  constructor(code: ModelErrorCode, message: string, filePath?: string) {
    super(message);
    this.name = "ModelFilesError";
    this.code = code;
    this.filePath = filePath;
  }
}

/** What a test gives in place of this machine: the system, its variables, and what is on disk. */
export interface DefaultDirOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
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
 * Resolve the platform state directory: override > TRELLIS_AUX_STATE > the new folder when it holds a file, else the old one when it exists, else the new one
 * (docs/v1.5.0/ax13-linux-folders.md 5.2).
 */
export function resolvePlatformStateDir(override?: string, o: DefaultDirOptions = {}): string {
  const fromArg = override?.trim();
  if (fromArg) return fromArg;
  const env = o.env ?? process.env;
  const fromEnv = env.TRELLIS_AUX_STATE?.trim();
  if (fromEnv) return fromEnv;
  const programData = env.ProgramData?.trim() || "C:\\ProgramData";
  const [now, old] =
    (o.platform ?? process.platform) === "win32"
      ? [path.join(programData, "Trellis", "auxstate"), path.join(programData, "Trellis", "aux", "state")]
      : [DEFAULT_LINUX_AUX_STATE, OLD_LINUX_AUX_STATE];
  return !(o.holdsFile ?? holdsFile)(now) && (o.exists ?? fs.existsSync)(old) ? old : now;
}

export interface ResolveModelDirOptions {
  modelDir?: string;
  stateDir?: string;
  repo?: string;
}

/** Resolve the target directory for model files: explicit modelDir > TRELLIS_EMBED_MODEL_DIR > <stateDir>/models/<repo>. */
export function resolveModelDir(opts: ResolveModelDirOptions = {}): string {
  const explicit = opts.modelDir?.trim();
  if (explicit) return explicit;
  const fromEnv = process.env.TRELLIS_EMBED_MODEL_DIR?.trim();
  if (fromEnv) return fromEnv;
  const repo = opts.repo ?? MINILM_SPEC.repo;
  return path.join(resolvePlatformStateDir(opts.stateDir), "models", ...repo.split("/"));
}

/**
 * Find an existing model directory if present (checks explicit modelDir, TRELLIS_EMBED_MODEL_DIR,
 * stateDir/models/<repo>, and ancestor models/ directories). Returns null when no model files exist.
 */
export function findExistingModelDir(opts: ResolveModelDirOptions = {}, spec: ModelSpec = MINILM_SPEC): string | null {
  const candidates: string[] = [];
  if (opts.modelDir?.trim()) candidates.push(opts.modelDir.trim());
  if (process.env.TRELLIS_EMBED_MODEL_DIR?.trim()) candidates.push(process.env.TRELLIS_EMBED_MODEL_DIR.trim());
  candidates.push(path.join(resolvePlatformStateDir(opts.stateDir), "models", ...spec.repo.split("/")));
  // The release bundle ships the model at <bundle>/models/<repo>; this module sits at <bundle>/packages/memory/src
  // or <bundle>/node_modules/@trellis/memory/src, so look in every ancestor directory's models/ folder.
  let anc = path.dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 7; i++) {
    candidates.push(path.join(anc, "models", ...spec.repo.split("/")));
    const up = path.dirname(anc);
    if (up === anc) break;
    anc = up;
  }

  for (const dir of candidates) {
    const allPresent = spec.files.every((f) => {
      const p = path.join(dir, ...f.relPath.split("/"));
      try {
        const st = fs.statSync(p);
        return st.isFile() && st.size > 0;
      } catch {
        return false;
      }
    });
    if (allPresent) return dir;
  }
  return null;
}

export interface VerifiedModelPaths {
  modelDir: string;
  weightsPath: string;
  tokenizerPath: string;
  tokenizerConfigPath: string;
  configPath: string;
}

export function sha256FileSync(filePath: string): string {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash("sha256").update(buf).digest("hex");
}

/**
 * Verify all required model + tokenizer files exist and match pinned byte sizes and SHA-256 checksums.
 * Completely offline; throws ModelFilesError ("missing" or "corrupt") on any problem.
 */
export function verifyModelFiles(modelDir: string, spec: ModelSpec = MINILM_SPEC): VerifiedModelPaths {
  if (!fs.existsSync(modelDir)) {
    throw new ModelFilesError(
      "missing",
      `embedding model directory missing: ${modelDir} (expected ${spec.id})`,
      modelDir,
    );
  }
  for (const f of spec.files) {
    const full = path.join(modelDir, ...f.relPath.split("/"));
    let st: fs.Stats;
    try {
      st = fs.statSync(full);
    } catch {
      throw new ModelFilesError(
        "missing",
        `embedding model file missing: ${full} (required for ${spec.id})`,
        full,
      );
    }
    if (!st.isFile() || st.size === 0) {
      throw new ModelFilesError(
        "missing",
        `embedding model file empty or not a regular file: ${full}`,
        full,
      );
    }
    if (st.size !== f.size) {
      throw new ModelFilesError(
        "corrupt",
        `embedding model file corrupt (size mismatch): ${full} (expected ${f.size} bytes, got ${st.size})`,
        full,
      );
    }
    const actual = sha256FileSync(full);
    if (actual !== f.sha256) {
      throw new ModelFilesError(
        "corrupt",
        `embedding model file corrupt (sha256 mismatch): ${full} (expected ${f.sha256}, got ${actual})`,
        full,
      );
    }
  }

  const configPath = path.join(modelDir, ...spec.configRelPath.split("/"));
  try {
    const cfg = JSON.parse(fs.readFileSync(configPath, "utf8")) as { hidden_size?: unknown };
    if (typeof cfg.hidden_size === "number" && cfg.hidden_size !== spec.dim) {
      throw new ModelFilesError(
        "corrupt",
        `embedding model config dimension mismatch in ${configPath}: expected ${spec.dim}, got ${cfg.hidden_size}`,
        configPath,
      );
    }
  } catch (err) {
    if (err instanceof ModelFilesError) throw err;
    throw new ModelFilesError("corrupt", `invalid JSON in ${configPath}: ${(err as Error).message}`, configPath);
  }

  return {
    modelDir,
    weightsPath: path.join(modelDir, ...spec.weightsRelPath.split("/")),
    tokenizerPath: path.join(modelDir, ...spec.tokenizerRelPath.split("/")),
    tokenizerConfigPath: path.join(modelDir, ...spec.tokenizerConfigRelPath.split("/")),
    configPath,
  };
}

/**
 * One line per pinned file, `relPath<TAB>size<TAB>sha256<TAB>url`, read by scripts/fetch-model.sh so the
 * release build fetches and verifies the exact files this module pins (one place for URLs and checksums).
 */
export function modelManifest(spec: ModelSpec = MINILM_SPEC, baseUrl = "https://huggingface.co"): string[] {
  const base = baseUrl.replace(/\/+$/, "");
  return spec.files.map((f) => `${f.relPath}\t${f.size}\t${f.sha256}\t${base}/${spec.repo}/resolve/main/${f.relPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === "manifest") {
  process.stdout.write(modelManifest(MINILM_SPEC, process.argv[3]).join("\n") + "\n");
}
