// Design 8 [memory] config parsing. (The runtime embedder wiring was removed in v1.2.0 H2: no product code called it.)
// Specification references:
// - docs/spec/05-design.md §8 (aux.toml [memory] embedder, model id, dimension, quantisation)
// - docs/spec/01-prd.md E03-S02 (model change triggers background re-embed, newest complete generation used)
// - docs/spikes/M1-embedding.md §6 (all-MiniLM-L6-v2@onnx-int8, 384d, int8)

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
