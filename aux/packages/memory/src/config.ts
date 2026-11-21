// Design 8 [memory] config parsing and runtime embedder wiring (generation switching + guard_notice on failure).
// Specification references:
// - docs/spec/05-design.md §8 (aux.toml [memory] embedder, model id, dimension, quantisation)
// - docs/spec/01-prd.md E03-S02 (model change triggers background re-embed, newest complete generation used)
// - docs/spikes/M1-embedding.md §6 (all-MiniLM-L6-v2@onnx-int8, 384d, int8)

import type { GenerationInfo } from "@trellis/aux-sdk";
import type { NodeDb } from "./db.ts";
import {
  HashEmbedder,
  type Embedder,
  type EmbedGuardNoticeFn,
  type EmbedLogFn,
} from "./embed.ts";
import { MiniLmEmbedder, type MiniLmLoadOptions } from "./minilm.ts";
import { MINILM_SPEC, ModelFilesError } from "./model-files.ts";

export type EmbedderMode = "minilm" | "onnx" | "hash" | "off";

export interface MemoryEmbedderConfig {
  embedder: EmbedderMode;
  model_id?: string;
  dim?: number;
  quantisation?: string;
  model_dir?: string;
}

export interface ResolvedMemoryEmbedderConfig {
  mode: EmbedderMode;
  modelId: string | null;
  dim: number;
  quantisation: "int8";
  modelDir?: string;
}

/**
 * Parse and validate `[memory]` embedder config per design 8 (`embedder`, `model_id`, `dim`, `quantisation`).
 * Throws ModelFilesError("config", ...) on invalid fields.
 */
export function parseMemoryEmbedderConfig(raw: Record<string, unknown> | MemoryEmbedderConfig): ResolvedMemoryEmbedderConfig {
  const modeRaw = raw.embedder;
  if (modeRaw !== "minilm" && modeRaw !== "onnx" && modeRaw !== "hash" && modeRaw !== "off") {
    throw new ModelFilesError(
      "config",
      `memory.embedder must be "minilm", "onnx", "hash", or "off", got ${JSON.stringify(modeRaw)}`,
    );
  }
  const quantRaw = raw.quantisation ?? "int8";
  if (quantRaw !== "int8") {
    throw new ModelFilesError(
      "config",
      `memory.quantisation must be "int8", got ${JSON.stringify(quantRaw)}`,
    );
  }
  const modelDir = typeof raw.model_dir === "string" && raw.model_dir.trim() ? raw.model_dir.trim() : undefined;

  if (modeRaw === "off") {
    return { mode: "off", modelId: null, dim: 0, quantisation: "int8", ...(modelDir ? { modelDir } : {}) };
  }

  if (modeRaw === "hash") {
    const dim = raw.dim ?? 384;
    if (typeof dim !== "number" || !Number.isInteger(dim) || dim < 1 || dim > 8192) {
      throw new ModelFilesError("config", `memory.dim must be an integer in 1..8192, got ${JSON.stringify(dim)}`);
    }
    const modelId = typeof raw.model_id === "string" && raw.model_id.trim() ? raw.model_id.trim() : `hash-v1-${dim}`;
    return { mode: "hash", modelId, dim, quantisation: "int8", ...(modelDir ? { modelDir } : {}) };
  }

  // "minilm" or "onnx"
  const dim = raw.dim ?? MINILM_SPEC.dim;
  if (dim !== MINILM_SPEC.dim) {
    throw new ModelFilesError(
      "config",
      `memory.dim for ${MINILM_SPEC.id} must be ${MINILM_SPEC.dim}, got ${JSON.stringify(dim)}`,
    );
  }
  const modelIdRaw = typeof raw.model_id === "string" && raw.model_id.trim() ? raw.model_id.trim() : MINILM_SPEC.id;
  if (modelIdRaw !== MINILM_SPEC.id && modelIdRaw !== MINILM_SPEC.name) {
    throw new ModelFilesError(
      "config",
      `memory.model_id for ${modeRaw} must be ${JSON.stringify(MINILM_SPEC.id)}, got ${JSON.stringify(modelIdRaw)}`,
    );
  }
  return {
    mode: modeRaw,
    modelId: MINILM_SPEC.id,
    dim: MINILM_SPEC.dim,
    quantisation: "int8",
    ...(modelDir ? { modelDir } : {}),
  };
}

export interface ConfigureEmbedderOptions {
  stateDir?: string;
  modelDir?: string;
  threads?: number;
  batchSize?: number;
  log?: EmbedLogFn;
  onGuardNotice?: EmbedGuardNoticeFn;
  /** Test hook: override MiniLmEmbedder.load for failure / switching tests without model files. */
  loadMiniLm?: (opts: MiniLmLoadOptions) => Promise<Embedder>;
}

export interface ConfigureEmbedderResult {
  config: ResolvedMemoryEmbedderConfig;
  embedder: Embedder | null;
  generation: GenerationInfo | null;
  fallbackUsed: boolean;
  error?: string;
}

/**
 * Configure or hot-switch the NodeDb embedder from `[memory]` config.
 * - Switching to a new model starts a background re-embed generation while queries keep using the newest complete one.
 * - Missing/corrupt model files or runtime errors log clearly, emit guard_notice, and degrade to keyword-only or the
 *   existing complete generation without crashing.
 */
export async function configureEmbedder(
  db: NodeDb,
  configInput: MemoryEmbedderConfig | EmbedderMode,
  opts: ConfigureEmbedderOptions = {},
): Promise<ConfigureEmbedderResult> {
  const raw = typeof configInput === "string" ? { embedder: configInput } : configInput;
  const config = parseMemoryEmbedderConfig(raw);
  const log: EmbedLogFn = opts.log ?? (() => {});
  const onGuardNotice: EmbedGuardNoticeFn = opts.onGuardNotice ?? (() => {});
  db.embeddings.setHooks({ log, onGuardNotice });

  if (config.mode === "off") {
    log("info", "embeddings disabled by configuration", { embedder: "off" });
    return { config, embedder: null, generation: null, fallbackUsed: false };
  }

  if (!db.vectors.enabled) {
    const reason = db.vectors.reason ?? "vectors disabled";
    log("warn", "vectors unavailable; staying keyword-only", { embedder: config.mode, reason });
    return { config, embedder: null, generation: null, fallbackUsed: true, error: reason };
  }

  if (config.mode === "hash") {
    const emb = new HashEmbedder({ dim: config.dim, id: config.modelId ?? undefined });
    const generation = db.embeddings.setEmbedder(emb);
    return { config, embedder: emb, generation, fallbackUsed: false };
  }

  // If NodeDb was reopened after editing config from hash -> minilm while a hash generation was already complete,
  // attach a HashEmbedder to that complete generation so queries keep working until minilm finishes building.
  for (const g of db.embeddings.listGenerations()) {
    if (g.state === "complete" && g.modelId.startsWith("hash-v1-")) {
      db.embeddings.attachCompleteEmbedder(new HashEmbedder({ dim: g.dim, id: g.modelId }));
    }
  }

  try {
    const loader = opts.loadMiniLm ?? ((o) => MiniLmEmbedder.load(o));
    const emb = await loader({
      modelDir: opts.modelDir ?? config.modelDir,
      stateDir: opts.stateDir,
      threads: opts.threads,
      batchSize: opts.batchSize,
    });
    const generation = db.embeddings.setEmbedder(emb);
    log("info", "local ONNX embedder configured", {
      model_id: emb.id,
      dim: emb.dim,
      quantizer: emb.quantizer,
      licence: emb.licence,
      generation: generation?.generation ?? null,
      state: generation?.state ?? null,
    });
    return { config, embedder: emb, generation, fallbackUsed: false };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log("error", "failed to load local ONNX embedder; degrading safely", {
      model_id: config.modelId,
      error: message,
    });
    await onGuardNotice({
      kind: "denial_breaker",
      detail: `local embedder (${config.modelId}) unavailable: ${message}`,
    });
    return { config, embedder: null, generation: null, fallbackUsed: true, error: message };
  }
}
