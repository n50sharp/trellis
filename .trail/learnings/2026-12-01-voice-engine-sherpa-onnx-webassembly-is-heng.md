---
title: "Voice engine: sherpa-onnx WebAssembly is too slow; speech-to-text only now"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_b49ed9ca
cost: { minutes: 1, tokens: 3448 }
id: l-8aed25c3
scope: repo
status: active
replaces: l-929565b9
src: agent
touches:
  - aux/packages/mission/src/voice/engine.ts
  - aux/packages/mission/src/voice/engine_worker.ts
  - aux/packages/mission/src/voice/fake_engine.ts
  - aux/packages/mission/src/voice/engine.test.ts
  - scripts/voice-bench.mjs
---

Decided: engine.ts is the main-thread queue (one job at a time, E_VOICE_OFF when enginePackReady(dir) is false, close() terminates the worker); engine_worker.ts loads sherpa-onnx 2.0.3 from the pack folder with createRequire and builds only SenseVoice (useInverseTextNormalization 1, language auto). Since R90 there is no Kokoro, no OfflineTts, no per-sentence splitting and the bench measures speech-to-text only (see the R90 listen-only learning). Tests use a fake worker .mjs, so no model is loaded in unit tests. Measured earlier with scripts/voice-bench.mjs --quick on this Linux dev box (load average 12-16, noisy): speech-to-text 1.2-1.4 s per 5 s of audio (target 0.6), about 0.9 cores, 820 MB peak RSS (that figure included Kokoro, so expect lower now). Round trip text was right in English and Chinese. Ruled out: more threads. The WASM build prints 'WASM does not support multi-threading. Changing num_threads from 2 to 1', so numThreads is ignored. Watch out: the WASM build cannot meet the speed target even allowing for the load; this is the owner's native-addon decision. Node strips types only: no TS parameter properties or enums in files a Worker loads. The bench exits 0 PASS, 1 FAIL, 2 cannot run.
