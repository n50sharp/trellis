// Spike M1 embedders: onnxruntime-node + @huggingface/tokenizers (pure JS), and node-llama-cpp with a GGUF file.
// Both produce unit-length Float32Array vectors. Shape mirrors the `Embedder` interface planned for
// @trellis/memory (docs/spec/05-design.md section 6.1; specs/004-m1-agent-remembers/tasks.md T030, T035).

import fs from "node:fs";
import os from "node:os";
import type { Candidate } from "./models.ts";
import { filePath, weightsPath } from "./models.ts";
import { normalize } from "./vecmath.ts";

export type TextKind = "query" | "document";

export interface Embedder {
  readonly candidate: Candidate;
  readonly dim: number;
  embed(texts: string[], kind: TextKind): Promise<Float32Array[]>;
  dispose(): Promise<void>;
}

const MAX_TOKENS = 512;
/** Same thread budget for both runtimes; their defaults (all cores, spinning) collapse on a busy host. */
export const THREADS = Number(process.env.M1_THREADS ?? Math.max(1, Math.min(4, os.availableParallelism())));

export async function loadEmbedder(c: Candidate): Promise<Embedder> {
  return c.runtime === "onnxruntime-node" ? loadOnnx(c) : loadLlama(c);
}

function prefixed(c: Candidate, texts: string[], kind: TextKind): string[] {
  const p = kind === "query" ? c.queryPrefix : c.docPrefix;
  return texts.map((t) => p + t);
}

async function loadOnnx(c: Candidate): Promise<Embedder> {
  const ort = await import("onnxruntime-node");
  const { Tokenizer } = await import("@huggingface/tokenizers");
  const tokJson = JSON.parse(fs.readFileSync(filePath(c, "tokenizer.json"), "utf8"));
  const tokCfg = JSON.parse(fs.readFileSync(filePath(c, "tokenizer_config.json"), "utf8"));
  const tokenizer = new Tokenizer(tokJson, tokCfg);
  const padContent = typeof tokCfg.pad_token === "string" ? tokCfg.pad_token : tokCfg.pad_token?.content;
  const padId: number = (tokJson.added_tokens ?? []).find((t: { content: string }) => t.content === padContent)?.id ?? 0;
  const session = await ort.InferenceSession.create(weightsPath(c), {
    executionProviders: ["cpu"],
    graphOptimizationLevel: "all",
    intraOpNumThreads: THREADS,
    interOpNumThreads: 1,
    enableCpuMemArena: process.env.M1_ORT_ARENA === "1",
  });
  const inputNames = new Set(session.inputNames);

  async function embed(texts: string[], kind: TextKind): Promise<Float32Array[]> {
    const enc = prefixed(c, texts, kind).map((t) => {
      const e = tokenizer.encode(t);
      return { ids: e.ids.slice(0, MAX_TOKENS), mask: e.attention_mask.slice(0, MAX_TOKENS) };
    });
    const b = enc.length;
    const len = Math.max(...enc.map((e) => e.ids.length));
    const ids = new BigInt64Array(b * len).fill(BigInt(padId));
    const mask = new BigInt64Array(b * len);
    enc.forEach((e, i) => {
      for (let j = 0; j < e.ids.length; j++) {
        ids[i * len + j] = BigInt(e.ids[j]);
        mask[i * len + j] = BigInt(e.mask[j]);
      }
    });
    const feeds: Record<string, InstanceType<typeof ort.Tensor>> = {};
    if (inputNames.has("input_ids")) feeds.input_ids = new ort.Tensor("int64", ids, [b, len]);
    if (inputNames.has("attention_mask")) feeds.attention_mask = new ort.Tensor("int64", mask, [b, len]);
    if (inputNames.has("token_type_ids")) feeds.token_type_ids = new ort.Tensor("int64", new BigInt64Array(b * len), [b, len]);
    const out = await session.run(feeds);
    const vectors: Float32Array[] = [];
    if (c.pooling === "sentence_embedding") {
      const t = out.sentence_embedding;
      const d = t.dims[1];
      const data = t.data as Float32Array;
      for (let i = 0; i < b; i++) vectors.push(normalize(data.subarray(i * d, (i + 1) * d)));
      return vectors;
    }
    const t = out.last_hidden_state ?? out[session.outputNames[0]];
    const [, seq, d] = t.dims;
    const data = t.data as Float32Array;
    for (let i = 0; i < b; i++) {
      const v = new Float32Array(d);
      if (c.pooling === "cls") {
        v.set(data.subarray(i * seq * d, i * seq * d + d));
      } else {
        let n = 0;
        for (let j = 0; j < seq; j++) {
          if (mask[i * len + j] === 0n) continue;
          n++;
          const off = (i * seq + j) * d;
          for (let k = 0; k < d; k++) v[k] += data[off + k];
        }
        for (let k = 0; k < d; k++) v[k] /= Math.max(n, 1);
      }
      vectors.push(normalize(v));
    }
    return vectors;
  }

  return { candidate: c, dim: c.dim, embed, dispose: () => session.release() };
}

async function loadLlama(c: Candidate): Promise<Embedder> {
  const { getLlama, LlamaLogLevel } = await import("node-llama-cpp");
  // CPU only and no source build or download: the same conditions as a packaged node.
  const llama = await getLlama({ gpu: false, build: "never", logLevel: LlamaLogLevel.error });
  const model = await llama.loadModel({ modelPath: weightsPath(c) });
  const ctx = await model.createEmbeddingContext({ contextSize: MAX_TOKENS, batchSize: MAX_TOKENS, threads: THREADS });

  async function embed(texts: string[], kind: TextKind): Promise<Float32Array[]> {
    const out: Float32Array[] = [];
    // node-llama-cpp evaluates one sequence per call; a batch is a loop.
    for (const t of prefixed(c, texts, kind)) out.push(normalize((await ctx.getEmbeddingFor(t)).vector));
    return out;
  }

  return {
    candidate: c,
    dim: c.dim,
    embed,
    dispose: async () => {
      await ctx.dispose();
      await model.dispose();
      await llama.dispose();
    },
  };
}
