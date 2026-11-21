// Spike M1 candidate catalog: model x runtime, file locations, prompts, pooling, licences.
// Spec: docs/spec/03-architecture.md line 624 "Embedding model"; docs/spec/01-prd.md E03-S02.

import fs from "node:fs";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

export const SPIKE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const MODELS_DIR = path.join(SPIKE_DIR, "models");

export type Runtime = "onnxruntime-node" | "node-llama-cpp";
export type Pooling = "mean" | "cls" | "sentence_embedding" | "runtime";

export interface Candidate {
  key: string;
  model: string;
  runtime: Runtime;
  repo: string;
  /** files relative to the repo root; the first one is the weights file the runtime opens */
  files: string[];
  dim: number;
  matryoshka: boolean;
  pooling: Pooling;
  queryPrefix: string;
  docPrefix: string;
  weightsLicence: string;
  /** true when this candidate is the spike's recommendation; the in-repo test runs it when its files exist */
  chosen?: boolean;
}

const TOK = ["tokenizer.json", "tokenizer_config.json", "config.json"];
const GEMMA_Q = "task: search result | query: ";
const GEMMA_D = "title: none | text: ";

export const CANDIDATES: Candidate[] = [
  {
    key: "minilm-l6/onnx-int8", model: "all-MiniLM-L6-v2", runtime: "onnxruntime-node", repo: "Xenova/all-MiniLM-L6-v2",
    files: ["onnx/model_quantized.onnx", ...TOK], dim: 384, matryoshka: false, pooling: "mean",
    queryPrefix: "", docPrefix: "", weightsLicence: "Apache-2.0",
  },
  {
    key: "bge-small-en-v1.5/onnx-int8", model: "bge-small-en-v1.5", runtime: "onnxruntime-node", repo: "Xenova/bge-small-en-v1.5",
    files: ["onnx/model_quantized.onnx", ...TOK], dim: 384, matryoshka: false, pooling: "cls",
    queryPrefix: "Represent this sentence for searching relevant passages: ", docPrefix: "", weightsLicence: "MIT",
  },
  {
    key: "nomic-v1.5/onnx-int8", model: "nomic-embed-text-v1.5", runtime: "onnxruntime-node", repo: "nomic-ai/nomic-embed-text-v1.5",
    files: ["onnx/model_quantized.onnx", ...TOK], dim: 768, matryoshka: true, pooling: "mean",
    queryPrefix: "search_query: ", docPrefix: "search_document: ", weightsLicence: "Apache-2.0",
  },
  {
    key: "embeddinggemma-300m/onnx-int8", model: "EmbeddingGemma-300M", runtime: "onnxruntime-node", repo: "onnx-community/embeddinggemma-300m-ONNX",
    files: ["onnx/model_quantized.onnx", "onnx/model_quantized.onnx_data", ...TOK], dim: 768, matryoshka: true,
    pooling: "sentence_embedding", queryPrefix: GEMMA_Q, docPrefix: GEMMA_D, weightsLicence: "Gemma Terms of Use",
  },
  {
    key: "bge-m3/onnx-int8", model: "bge-m3", runtime: "onnxruntime-node", repo: "Xenova/bge-m3",
    files: ["onnx/model_quantized.onnx", ...TOK], dim: 1024, matryoshka: false, pooling: "cls",
    queryPrefix: "", docPrefix: "", weightsLicence: "MIT",
  },
  {
    key: "nomic-v1.5/gguf-q8_0", model: "nomic-embed-text-v1.5", runtime: "node-llama-cpp", repo: "nomic-ai/nomic-embed-text-v1.5-GGUF",
    files: ["nomic-embed-text-v1.5.Q8_0.gguf"], dim: 768, matryoshka: true, pooling: "runtime",
    queryPrefix: "search_query: ", docPrefix: "search_document: ", weightsLicence: "Apache-2.0",
  },
  {
    key: "embeddinggemma-300m/gguf-q8_0", model: "EmbeddingGemma-300M", runtime: "node-llama-cpp", repo: "ggml-org/embeddinggemma-300M-GGUF",
    files: ["embeddinggemma-300M-Q8_0.gguf"], dim: 768, matryoshka: true, pooling: "runtime",
    queryPrefix: GEMMA_Q, docPrefix: GEMMA_D, weightsLicence: "Gemma Terms of Use",
  },
];

export function filePath(c: Candidate, file: string): string {
  return path.join(MODELS_DIR, ...c.repo.split("/"), ...file.split("/"));
}

export function weightsPath(c: Candidate): string {
  return filePath(c, c.files[0]);
}

export function missingFiles(c: Candidate): string[] {
  return c.files.map((f) => filePath(c, f)).filter((p) => !(fs.existsSync(p) && fs.statSync(p).size > 0));
}

export function weightsBytes(c: Candidate): number {
  return c.files.filter((f) => /\.(onnx|onnx_data|gguf)$/.test(f)).reduce((s, f) => s + fs.statSync(filePath(c, f)).size, 0);
}

/** Downloads missing files from huggingface.co into models/. Used by bench.ts only, never by tests. */
export async function download(c: Candidate, log: (s: string) => void): Promise<void> {
  for (const f of c.files) {
    const dest = filePath(c, f);
    if (fs.existsSync(dest) && fs.statSync(dest).size > 0) continue;
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const url = `https://huggingface.co/${c.repo}/resolve/main/${f}`;
    log(`downloading ${url}`);
    const res = await fetch(url, { redirect: "follow" });
    if (!res.ok || !res.body) throw new Error(`GET ${url}: HTTP ${res.status}`);
    const part = `${dest}.part`;
    await pipeline(Readable.fromWeb(res.body as never), fs.createWriteStream(part));
    fs.renameSync(part, dest);
  }
}
