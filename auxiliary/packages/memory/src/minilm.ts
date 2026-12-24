// Real local ONNX embedder (all-MiniLM-L6-v2, Apache-2.0, 384d, int8) with lazy onnxruntime-node loading.
// Specification references:
// - docs/spikes/M1-embedding.md §1, §4, §6 (all-MiniLM-L6-v2@onnx-int8, 384d, mean pooling + L2 normalise)
// - docs/spec/01-prd.md E03-S02 (local pinned model, licence on record, background re-embed)
// - docs/spec/05-design.md §8 ([memory] embedder, model id, dimension, quantisation)

import path from "node:path";
import { pathToFileURL } from "node:url";

import { l2normalise, type Embedder } from "./embed.ts";
import {
  MINILM_SPEC,
  ModelFilesError,
  findExistingModelDir,
  resolveModelDir,
  verifyModelFiles,
  type ModelSpec,
} from "./model-files.ts";
import { BertWordPieceTokenizer, DEFAULT_MAX_TOKENS } from "./tokenizer.ts";

export interface MiniLmLoadOptions {
  /** Explicit model directory containing onnx/model_quantized.onnx, tokenizer.json, tokenizer_config.json, config.json. */
  modelDir?: string;
  /** Platform state directory (used when modelDir and TRELLIS_EMBED_MODEL_DIR are unset). */
  stateDir?: string;
  /** Expected model specification (defaults to MINILM_SPEC). */
  spec?: ModelSpec;
  /** Maximum wordpiece tokens per sequence including [CLS]/[SEP] (default 512). */
  maxTokens?: number;
  /** Maximum texts per ONNX Runtime batch call (default 32). */
  batchSize?: number;
  /** ORT intra-op threads (default 1). */
  threads?: number;
  /** Enable ORT CPU memory arena (default false to cap RSS per spike M1). */
  enableCpuMemArena?: boolean;
  /** Test seam: replaces loadOnnxRuntime. */
  loadOrt?: () => Promise<OrtModule>;
}

type OrtTensor = {
  dims: readonly number[];
  data: Float32Array;
};

type OrtSession = {
  inputNames: readonly string[];
  outputNames: readonly string[];
  run(feeds: Record<string, unknown>): Promise<Record<string, OrtTensor>>;
  release(): Promise<void>;
};

type OrtModule = {
  Tensor: new (type: "int64", data: BigInt64Array, dims: number[]) => unknown;
  InferenceSession: {
    create(
      path: string,
      options: {
        executionProviders: string[];
        graphOptimizationLevel: string;
        intraOpNumThreads: number;
        interOpNumThreads: number;
        enableCpuMemArena: boolean;
      },
    ): Promise<OrtSession>;
  };
};

let cachedOrt: Promise<OrtModule> | null = null;

/** Lazily load onnxruntime-node only when real ONNX inference is requested. */
export function loadOnnxRuntime(): Promise<OrtModule> {
  if (cachedOrt === null) {
    cachedOrt = (async () => {
      // Resolve relative to this package/workspace so pnpm hoists or workspace root deps both work cleanly.
      const resolved = import.meta.resolve("onnxruntime-node", pathToFileURL(path.resolve(import.meta.dirname, "..", "package.json")).href);
      const mod = (await import(resolved)) as OrtModule & { default?: OrtModule };
      return mod.InferenceSession ? mod : (mod.default ?? mod);
    })().catch((err) => {
      cachedOrt = null;
      throw err;
    });
  }
  return cachedOrt;
}

export const DEFAULT_MINILM_BATCH = 32;

export class MiniLmEmbedder implements Embedder {
  readonly id: string;
  readonly dim: number;
  readonly quantizer = "int8" as const;
  readonly licence: string;
  readonly modelDir: string;
  readonly #weightsPath: string;
  readonly #tokenizer: BertWordPieceTokenizer;
  readonly #batchSize: number;
  readonly #threads: number;
  readonly #enableCpuMemArena: boolean;
  readonly #loadOrt: () => Promise<OrtModule>;
  #ort: OrtModule | null = null;
  #session: OrtSession | null = null;
  #inputNames: Set<string> | null = null;
  #sessionPromise: Promise<{ ort: OrtModule; session: OrtSession; inputNames: Set<string> }> | null = null;
  #disposed = false;

  private constructor(
    spec: ModelSpec,
    modelDir: string,
    weightsPath: string,
    tokenizer: BertWordPieceTokenizer,
    batchSize: number,
    threads: number,
    enableCpuMemArena: boolean,
    loadOrt: () => Promise<OrtModule>,
  ) {
    this.id = spec.id;
    this.dim = spec.dim;
    this.licence = spec.licence;
    this.modelDir = modelDir;
    this.#weightsPath = weightsPath;
    this.#tokenizer = tokenizer;
    this.#batchSize = batchSize;
    this.#threads = threads;
    this.#enableCpuMemArena = enableCpuMemArena;
    this.#loadOrt = loadOrt;
  }

  /**
   * Verify model + tokenizer files offline; defer loading onnxruntime-node and opening the ONNX CPU session
   * until the first embed() call. Throws ModelFilesError if files are missing or fail SHA-256 verification.
   */
  static async load(opts: MiniLmLoadOptions = {}): Promise<MiniLmEmbedder> {
    const spec = opts.spec ?? MINILM_SPEC;
    const modelDir =
      findExistingModelDir({ modelDir: opts.modelDir, stateDir: opts.stateDir, repo: spec.repo }, spec) ??
      resolveModelDir({ modelDir: opts.modelDir, stateDir: opts.stateDir, repo: spec.repo });
    const paths = verifyModelFiles(modelDir, spec);
    const maxTokens = opts.maxTokens ?? DEFAULT_MAX_TOKENS;
    const tokenizer = BertWordPieceTokenizer.fromFiles(paths.tokenizerPath, paths.tokenizerConfigPath, maxTokens);
    const threads = Math.max(1, opts.threads ?? 1);
    const enableCpuMemArena = opts.enableCpuMemArena ?? false;
    const batchSize = Math.max(1, opts.batchSize ?? DEFAULT_MINILM_BATCH);
    const loadOrt = opts.loadOrt ?? loadOnnxRuntime;
    return new MiniLmEmbedder(spec, modelDir, paths.weightsPath, tokenizer, batchSize, threads, enableCpuMemArena, loadOrt);
  }

  async #ensureSession(): Promise<{ ort: OrtModule; session: OrtSession; inputNames: Set<string> }> {
    if (this.#session !== null && this.#ort !== null && this.#inputNames !== null) {
      return { ort: this.#ort, session: this.#session, inputNames: this.#inputNames };
    }
    if (this.#sessionPromise === null) {
      this.#sessionPromise = (async () => {
        const ort = await this.#loadOrt();
        const session = await ort.InferenceSession.create(this.#weightsPath, {
          executionProviders: ["cpu"],
          graphOptimizationLevel: "all",
          intraOpNumThreads: this.#threads,
          interOpNumThreads: 1,
          enableCpuMemArena: this.#enableCpuMemArena,
        });
        if (this.#disposed) {
          await session.release();
          throw new Error("MiniLmEmbedder has been disposed");
        }
        const inputNames = new Set(session.inputNames);
        this.#ort = ort;
        this.#session = session;
        this.#inputNames = inputNames;
        return { ort, session, inputNames };
      })().catch((err) => {
        this.#sessionPromise = null;
        throw err;
      });
    }
    return this.#sessionPromise;
  }

  async embed(texts: string[]): Promise<Float32Array[]> {
    if (this.#disposed) throw new Error("MiniLmEmbedder has been disposed");
    if (texts.length === 0) return [];

    const loaded = await this.#ensureSession();
    const out: Float32Array[] = [];
    for (let off = 0; off < texts.length; off += this.#batchSize) {
      const slice = texts.slice(off, off + this.#batchSize);
      const vecs = await this.#runBatch(slice, loaded);
      out.push(...vecs);
    }
    return out;
  }

  async #runBatch(
    texts: string[],
    loaded: { ort: OrtModule; session: OrtSession; inputNames: Set<string> },
  ): Promise<Float32Array[]> {
    const encoded = texts.map((t) => this.#tokenizer.encode(t));
    const b = encoded.length;
    const seqLen = Math.max(1, ...encoded.map((e) => e.inputIds.length));
    const ids = new BigInt64Array(b * seqLen).fill(BigInt(this.#tokenizer.padId));
    const mask = new BigInt64Array(b * seqLen);

    for (let i = 0; i < b; i++) {
      const e = encoded[i]!;
      for (let j = 0; j < e.inputIds.length; j++) {
        ids[i * seqLen + j] = BigInt(e.inputIds[j]!);
        mask[i * seqLen + j] = BigInt(e.attentionMask[j]!);
      }
    }

    const feeds: Record<string, unknown> = {};
    if (loaded.inputNames.has("input_ids")) feeds.input_ids = new loaded.ort.Tensor("int64", ids, [b, seqLen]);
    if (loaded.inputNames.has("attention_mask")) feeds.attention_mask = new loaded.ort.Tensor("int64", mask, [b, seqLen]);
    if (loaded.inputNames.has("token_type_ids")) {
      feeds.token_type_ids = new loaded.ort.Tensor("int64", new BigInt64Array(b * seqLen), [b, seqLen]);
    }

    const res = await loaded.session.run(feeds);
    const tensor = res.last_hidden_state ?? res[loaded.session.outputNames[0]!]!;
    const dims = tensor.dims;
    const seq = dims[1]!;
    const d = dims[2]!;
    if (d !== this.dim) {
      throw new ModelFilesError("corrupt", `unexpected output dim ${d}, expected ${this.dim}`);
    }
    const data = tensor.data;
    const vectors: Float32Array[] = [];

    for (let i = 0; i < b; i++) {
      const v = new Float32Array(d);
      let count = 0;
      for (let j = 0; j < seq; j++) {
        if (mask[i * seqLen + j] === 0n) continue;
        count++;
        const base = (i * seq + j) * d;
        for (let k = 0; k < d; k++) v[k]! += data[base + k]!;
      }
      const denom = Math.max(count, 1);
      for (let k = 0; k < d; k++) v[k]! /= denom;
      vectors.push(l2normalise(v));
    }
    return vectors;
  }

  async dispose(): Promise<void> {
    if (this.#disposed) return;
    this.#disposed = true;
    if (this.#session !== null) {
      await this.#session.release();
      return;
    }
    if (this.#sessionPromise !== null) {
      try {
        const { session } = await this.#sessionPromise;
        await session.release();
      } catch {
        // Session creation failed or saw #disposed; nothing left to release.
      }
    }
  }
}
