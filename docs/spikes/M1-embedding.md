# Spike M1: local embedding model and runtime for `@trellis/memory`

| Field | Value |
|---|---|
| Spike | M1 (`specs/004-m1-agent-remembers`, sprint 4 wave 1, card S5) |
| Gates | E03-S02 (`docs/spec/01-prd.md`), "Embedding model" (`docs/spec/03-architecture.md` line 624), research 13 §1.2-1.4 |
| Date | 2026-11-21 |
| Status | **PASS on Linux (`linux-x64`) and Windows (`win32-x64`)** |
| Code & Tests | `aux/spikes/m1-embed/src/{corpus,models,embedders,vecmath,retrieval,run,bench}.ts`, `src/spike.test.ts` |
| Reproduce | `cd aux/spikes/m1-embed && npm ci && node --test src/*.test.ts && node bench.ts` (full, ~1.5 GB download) or `node bench.ts --quick` |
| Raw data | `aux/spikes/m1-embed/results.json` (2026-11-21T07:55Z, one full run, 276 s) |

## 1. Question and result
Which local, offline embedding model and which Node runtime should `@trellis/memory` use?

**Recommendation:** **all-MiniLM-L6-v2** (Apache-2.0), **384 dims** (full; it is not a Matryoshka model), **int8**
with a scale calibrated on the stored vectors, on **onnxruntime-node 1.31.1** (CPU) with **@huggingface/tokenizers
0.2.0** (pure JS), stored in sqlite-vec `int8[384]`. Fuse with BM25 only when the query looks like an identifier
(the "gated" fusion below). This ships in the installer (22 MB weights), costs about 150 MB peak RSS and 2-10 ms per
embedding, and scores recall@10 0.925 with gated fusion, 4.2 points below the best model (EmbeddingGemma, 0.967),
whose Gemma Terms of Use we do not want to pass on in our installer. EmbeddingGemma is the opt-in upgrade (section 5).

## 2. Setup
- Corpus (`src/corpus.ts`): 400 items, deterministic (seeded PRNG, identical on every OS). 65 hand-written targets
  (preferences, hosts, error texts, code identifiers, French/German/Spanish/Japanese/Chinese lines), 25 near misses
  that share words with a target, and 310 generated distractors. 60 queries: 45 paraphrases (few shared words) and
  15 exact identifiers (`TRELLIS_AUX_STATE`, `cap-0042`, a UUID, a sha256...).
- Per candidate, a fresh child process (clean RSS): load, 60 queries embedded one by one (batch 1), 400 items in
  batches of 16, vectors checked for dimension and unit length. 4 threads for both runtimes (`M1_THREADS`); ORT CPU
  arena off (`M1_ORT_ARENA=1` turns it on; on it cost EmbeddingGemma 1.5 GB peak instead of 0.87 GB).
- Retrieval in `node:sqlite` (SQLite 3.53.4): FTS5 `porter unicode61` BM25 (OR of quoted tokens, stopwords dropped,
  top 50); sqlite-vec `vec0` cosine KNN (top 50) at `float[d]` and `int8[d]` (`vec_int8(?)`, `k` bound as `BigInt`);
  Matryoshka models also at 256 dims (truncate, then renormalise). sqlite-vec 0.1.9 comes from npm; its tarballs
  are byte-identical (same sha512) to `aux/vendor/sqlite-vec/`.
- Host: AMD Ryzen 9 5900X VM, 6 vCPUs, **shared** (load average about 6 during the run), Node v26.8.1.
  Timings are noisy, especially batch 1 (see EmbeddingGemma ONNX batch 1 below); recall is exact and repeatable.

## 3. Results (Linux, `results.json`)
Cost. RSS is the delta from process start; ms is per embedding.

| model / runtime | dim | weights MB | load ms | RSS load / peak MB | ms b1 / b16 |
|---|---:|---:|---:|---:|---:|
| all-MiniLM-L6-v2 / ORT int8 | 384 | 21.9 | 187 | 82 / 152 | 2.2 / 2.5 |
| bge-small-en-v1.5 / ORT int8 | 384 | 32.4 | 340 | 97 / 189 | 7.3 / 6.6 |
| nomic-embed-text-v1.5 / ORT int8 | 768 | 130.9 | 805 | 325 / 487 | 30 / 32 |
| EmbeddingGemma-300M / ORT int8 | 768 | 295.1 | 2132 | 333 / 872 | 937 (noise) / 116 |
| bge-m3 / ORT int8 | 1024 | 543.3 | 4896 | 1000 / 1051 | 53 / 74 |
| nomic-embed-text-v1.5 / node-llama-cpp Q8_0 | 768 | 139.4 | 1941 | 224 / 314 | 55 / 106 |
| EmbeddingGemma-300M / node-llama-cpp Q8_0 | 768 | 318.1 | 4611 | 554 / 1183 | 113 / 109 |

Recall@10 (all 60 queries; P = 45 paraphrases, X = 15 exact). Vector only, int8, at full dim and at 256 dims.

| model / runtime | int8 full | P / X | int8-256 | RRF 1:1 | gated |
|---|---:|---:|---:|---:|---:|
| all-MiniLM-L6-v2 / ORT | **0.908** | 0.900 / 0.933 | n/a | 0.800 | **0.925** |
| bge-small-en-v1.5 / ORT | 0.758 | 0.700 / 0.933 | n/a | 0.717 | 0.775 |
| nomic v1.5 / ORT | 0.808 | 0.767 / 0.933 | 0.842 | 0.767 | 0.825 |
| EmbeddingGemma-300M / ORT | **0.967** | 0.956 / 1.000 | 0.950 | 0.767 | **0.967** |
| bge-m3 / ORT | 0.917 | 0.889 / 1.000 | n/a | 0.767 | 0.917 |
| nomic v1.5 / llama.cpp | 0.842 | 0.789 / 1.000 | 0.842 | 0.750 | 0.842 |
| EmbeddingGemma-300M / llama.cpp | 0.950 | 0.933 / 1.000 | 0.950 | 0.767 | 0.950 |
| BM25 only (FTS5 porter) | 0.600 | 0.467 / 1.000 | | | |

- **int8 costs nothing measurable.** float and int8 recall@10 are identical at full dim in every row (at most one
  query moves at recall@5 or at 256 dims). Keep int8 (4x smaller rows, as research 13 §1.4 proposes).
- **Matryoshka 256 dims:** EmbeddingGemma loses 1.7 points (0.967 to 0.950); nomic gains (0.808 to 0.842, noise
  on a small corpus). Fine where it saves space; MiniLM is already at 384.
- **Equal-weight RRF k = 60 is worse than vector only for paraphrases** (MiniLM 0.908 to 0.800, Gemma 0.967 to
  0.767). BM25 only gets 0.467 of the paraphrases, and its OR query puts near misses into both lists; any item in
  both lists gets a second 1/(k+rank) and climbs over a target found by the vector list alone. BM25 does make every
  exact identifier work (X = 1.000 for every model). Weighting the vector list higher helps but does not fix it:
  BM25 : vector 1:2 gives MiniLM 0.800, Gemma 0.783; 1:4 gives 0.825 and 0.867.
- **Gated fusion is the best of both:** vector only, unless `looksLikeIdentifier(query)` (snake_case, camelCase,
  dotted or numbered tokens, codes like `EACCES`, `--flags`) is true, then RRF 1:1 k = 60. MiniLM 0.925
  (P 0.900, X 1.000), Gemma 0.967. The gate misses one of 15 (`frozen-lockfile`: lowercase with hyphens reads like
  `end-of-day`) and never fires on a paraphrase. It is tuned on this corpus, so T035 must re-check it on real data.
- **bge-m3** (MIT, multilingual): 0.917, the best permissive model, but 543 MB of weights and 1 GB RSS for 0.9
  points over MiniLM. **bge-small** is clearly worse (0.758).
- **node-llama-cpp (GGUF) vs ORT:** same model, similar recall (Gemma 0.950 vs 0.967) but it evaluates one sequence
  per call, so batch 16 is no faster than batch 1 (nomic: 106 ms vs ORT 32 ms), and it needs more RSS. With its
  default thread count (all cores, spinning) on this shared host the first run took 38 min, and the Gemma GGUF child
  hung until killed. `threads: 4` fixed both. Prefer ORT.

## 4. Licences
| component | licence | link | may we ship it in our installer? |
|---|---|---|---|
| all-MiniLM-L6-v2 (Xenova ONNX conversion) | Apache-2.0 | https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2 | yes, with the licence text and NOTICE |
| bge-small-en-v1.5 | MIT | https://huggingface.co/BAAI/bge-small-en-v1.5 | yes |
| nomic-embed-text-v1.5 (ONNX, GGUF) | Apache-2.0 | https://huggingface.co/nomic-ai/nomic-embed-text-v1.5 | yes |
| bge-m3 | MIT | https://huggingface.co/BAAI/bge-m3 | yes |
| EmbeddingGemma-300M (ONNX, GGUF) | Gemma Terms of Use + Gemma Prohibited Use Policy | https://ai.google.dev/gemma/terms, https://ai.google.dev/gemma/prohibited_use_policy | allowed but with conditions, so **not by default**: we would have to make the use restrictions an enforceable part of our own licence, give every recipient a copy of the terms and ship the notice "Gemma is provided under and subject to the Gemma Terms of Use found at ai.google.dev/gemma/terms". It is not an open-source licence, and the download on Hugging Face is gated behind accepting the terms |
| onnxruntime-node 1.31.1 | MIT | https://github.com/microsoft/onnxruntime/blob/main/LICENSE | yes |
| @huggingface/tokenizers 0.2.0 | Apache-2.0 | https://github.com/huggingface/tokenizers.js | yes |
| node-llama-cpp 3.22.3 (llama.cpp) | MIT (MIT) | https://github.com/withcatai/node-llama-cpp, https://github.com/ggml-org/llama.cpp | yes |
| sqlite-vec 0.1.9 | MIT OR Apache-2.0 | https://github.com/asg017/sqlite-vec | yes (already vendored) |

## 5. Native binaries per OS
| runtime | linux-x64 | linux-arm64 | win32-x64 |
|---|---|---|---|
| onnxruntime-node 1.31.1 (CPU) | `libonnxruntime.so.1` 47.6 MB + `onnxruntime_binding.node` 0.5 MB | `libonnxruntime.so.1` 25.3 MB + binding 0.55 MB | `onnxruntime.dll` 31.7 MB + binding 0.36 MB (`DirectML.dll` + `dxcompiler.dll` 36.5 MB only for GPU) |
| node-llama-cpp 3.22.3 (CPU) | `@node-llama-cpp/linux-x64` 34.3 MB | `@node-llama-cpp/linux-arm64` 20.9 MB | `@node-llama-cpp/win-x64` 34.0 MB (registry unpacked size, not run here) |
| @huggingface/tokenizers | none (pure JS) | none | none |

- The npm `onnxruntime-node` package carries all platforms (307 MB unpacked) and its install script downloads
  285 MB of CUDA/TensorRT providers on linux-x64. `.npmrc` sets `onnxruntime-node-install=skip`. The platform pack
  (`docs/spec/05-design.md` §9) should carry only the one OS's library and binding, Authenticode-signed on Windows.
- npm also installs node-llama-cpp's CUDA, CUDA-ext and Vulkan prebuilts (200 + 397 + 73 MB on Linux), unused with
  `gpu: false`. `npm install` took 4 min 24 s, mostly those.

## 6. Recommendation for T030 / T034 / T035
- Model `all-MiniLM-L6-v2`, ONNX `model_quantized.onnx` (22 MB), shipped in the installer with its licence. Record
  model id `all-MiniLM-L6-v2@onnx-int8`, `dim = 384`, quantiser `int8/calibrated-q0.999` on every row
  (research 13 §1.4). Mean pooling over the attention mask, then L2 normalise. No query or document prefix.
- Runtime `onnxruntime-node` CPU, `intraOpNumThreads = min(4, cores)`, `interOpNumThreads = 1`, CPU arena off;
  tokenizer `@huggingface/tokenizers` reading `tokenizer.json`. MiniLM was trained on 128 word pieces and is meant
  for up to 256: chunk long items to about 200 tokens.
- Fusion: gated (`looksLikeIdentifier` then RRF 1:1 k = 60, else vector only). T030 keeps the BM25/vector weights
  and the gate in one const; T035 tunes them on real ledger data.
- Upgrade path: EmbeddingGemma-300M (ONNX int8, 768 dims or 256 Matryoshka, prefixes `task: search result | query: `
  and `title: none | text: `) as an opt-in download the owner accepts the Gemma terms for, on hosts with 1 GB spare.
  The embedder interface is per model id, so a switch re-embeds in the background. bge-m3 is the MIT alternative
  if multilingual recall becomes a problem.

## 7. Tests
`node --test src/*.test.ts` (12 tests, under 1 s): corpus shape (400 / 60 / 15, unique ids, deterministic, exact
queries quote their target), RRF (k = 60, weights, ties, duplicates), the identifier gate, recall@k, normalise,
Matryoshka truncate + renormalise, int8 calibrate / quantise / clip / round trip, FTS5 query building, and the
FTS5 + sqlite-vec float/int8 path with fake vectors. One live check (MiniLM on a 20-item slice) runs when
`models/Xenova/all-MiniLM-L6-v2/` exists and **skips with a message** when it does not (CI has no model; tests
never download). `node bench.ts` downloads missing models (from huggingface.co) and ends with `M1_BENCH_DONE`.

## Windows result
Run by the orchestrator on Ryzen (AMD Ryzen 9 5900X, 24 threads, Windows, Node v26.13.0, SQLite 3.54.0),
2026-11-21T08:05Z: `npm ci` PASS; `node --test src/spike.test.ts` 12/12 pass, 0 skipped (live MiniLM check ran);
`node bench.ts --quick` PASS in 5 s.

| all-MiniLM-L6-v2 / ORT int8 | load ms | RSS load / peak MB | ms b1 / b16 | int8 r10 | P / X | RRF 1:1 | gated |
|---|---:|---:|---:|---:|---:|---:|---:|
| win32-x64 | 296 | 71 / 90 | 1.7 / 2.5 | 0.908 | 0.900 / 0.933 | 0.800 | 0.925 |

Recall is identical to Linux in every column. `onnxruntime.dll` was present and loaded with Trend Micro Maximum
Security and Bitdefender active (Defender real-time off); nothing quarantined or blocked. **Status: PASS on Linux
and Windows.**

## Owner decision (2026-11-21)
Cheng chose all-MiniLM-L6-v2 (Apache-2.0) as the shipped default, with EmbeddingGemma-300M as an optional
extra later (opt-in download after the owner accepts the Gemma terms). T035 is cleared to start on that basis.
