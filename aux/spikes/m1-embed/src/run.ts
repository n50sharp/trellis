// Spike M1: measure one candidate (load time, RSS delta, ms per embedding at batch 1 and 16) and score recall@k.
// Run as a child process by bench.ts so every candidate starts from a clean RSS:
//   node src/run.ts <candidate key>     -> prints one line "M1_RESULT <json>"
// Spec: docs/spec/research/13-memory-context-selfmod.md section 1.4.

import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import type { Corpus } from "./corpus.ts";
import { buildCorpus } from "./corpus.ts";
import { loadEmbedder } from "./embedders.ts";
import type { Candidate } from "./models.ts";
import { CANDIDATES, weightsBytes } from "./models.ts";
import type { EvalResult, VectorVariant } from "./retrieval.ts";
import { evaluate } from "./retrieval.ts";
import { l2norm } from "./vecmath.ts";

export interface CandidateResult {
  key: string;
  model: string;
  runtime: string;
  dim: number;
  weightsMB: number;
  loadMs: number;
  rssLoadMB: number;
  rssPeakMB: number;
  msPerEmbedBatch1: number;
  msPerEmbedBatch16: number;
  embedAllMs: number;
  eval: EvalResult;
}

export function variantsFor(c: Candidate): VectorVariant[] {
  const v: VectorVariant[] = [
    { name: `float${c.dim}`, dim: c.dim, type: "float" },
    { name: `int8-${c.dim}`, dim: c.dim, type: "int8" },
  ];
  if (c.matryoshka) {
    v.push({ name: "float256", dim: 256, type: "float" }, { name: "int8-256", dim: 256, type: "int8" });
  }
  return v;
}

const mb = (b: number) => Math.round((b / 1048576) * 10) / 10;

export async function runCandidate(c: Candidate, corpus: Corpus = buildCorpus()): Promise<CandidateResult> {
  let peak = 0;
  const sample = () => { peak = Math.max(peak, process.memoryUsage().rss); };
  const rss0 = process.memoryUsage().rss;
  const t0 = performance.now();
  const emb = await loadEmbedder(c);
  const loadMs = performance.now() - t0;
  const rssLoad = process.memoryUsage().rss;
  sample();
  try {
    await emb.embed(["warm up"], "query");
    const tAll = performance.now();
    // batch 1: every query alone
    const tq = performance.now();
    const queryVectors: Float32Array[] = [];
    for (const q of corpus.queries) {
      queryVectors.push((await emb.embed([q.text], "query"))[0]);
      sample();
    }
    const msBatch1 = (performance.now() - tq) / corpus.queries.length;
    // batch 16: the documents
    const td = performance.now();
    const docVectors: Float32Array[] = [];
    for (let i = 0; i < corpus.items.length; i += 16) {
      docVectors.push(...(await emb.embed(corpus.items.slice(i, i + 16).map((it) => it.text), "document")));
      sample();
    }
    const msBatch16 = (performance.now() - td) / corpus.items.length;
    const embedAllMs = performance.now() - tAll;
    for (const v of [...queryVectors, ...docVectors]) {
      if (v.length !== c.dim) throw new Error(`${c.key}: got dim ${v.length}, expected ${c.dim}`);
      if (Math.abs(l2norm(v) - 1) > 1e-3) throw new Error(`${c.key}: vector not unit length`);
    }
    const ev = evaluate(corpus, docVectors, queryVectors, variantsFor(c));
    sample();
    return {
      key: c.key, model: c.model, runtime: c.runtime, dim: c.dim, weightsMB: mb(weightsBytes(c)),
      loadMs: Math.round(loadMs), rssLoadMB: mb(rssLoad - rss0), rssPeakMB: mb(peak - rss0),
      msPerEmbedBatch1: Math.round(msBatch1 * 100) / 100, msPerEmbedBatch16: Math.round(msBatch16 * 100) / 100,
      embedAllMs: Math.round(embedAllMs), eval: ev,
    };
  } finally {
    await emb.dispose();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const key = process.argv[2];
  const c = CANDIDATES.find((x) => x.key === key);
  if (!c) {
    console.error(`unknown candidate ${key}`);
    process.exit(2);
  }
  const r = await runCandidate(c);
  process.stdout.write(`M1_RESULT ${JSON.stringify(r)}\n`);
}
