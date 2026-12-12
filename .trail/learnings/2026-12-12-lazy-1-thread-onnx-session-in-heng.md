---
title: Lazy 1-thread ONNX session in MiniLmEmbedder
author: Heng
date: 2026-12-12
branch: sf/trellis-harness/t_8b773de3
id: l-055ad7be
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/minilm.ts
---

Decided: MiniLmEmbedder.load (aux/packages/memory/src/minilm.ts) still verifies model files and loads BertWordPieceTokenizer so selectEmbedder and configureEmbedder still fall back on missing/corrupt files, while loadOnnxRuntime() and InferenceSession.create() are deferred to MiniLmEmbedder.#ensureSession() on the first non-empty embed() call using one shared #sessionPromise and intraOpNumThreads: 1, interOpNumThreads: 1 (default threads changed from min(4, availableParallelism) to 1). Ruled out: deferring verifyModelFiles to embed(), which would break startup fallback to HashEmbedder. Watch out: dispose() can be called before any embed() or while #sessionPromise is in flight, so dispose() must avoid triggering load and release the session if #disposed flips mid-load; failed #sessionPromise resets to null so transient errors do not poison the instance.
