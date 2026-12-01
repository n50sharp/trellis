---
title: "Voice engine: sherpa-onnx WebAssembly runs but is far too slow"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_0299568d
cost: { minutes: 9, tokens: 127835 }
id: l-929565b9
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/voice/engine.test.ts
  - aux/packages/mission/src/voice/engine_worker.ts
  - scripts/voice-bench.mjs
  - aux/packages/mission/src/voice/engine.ts
  - aux/packages/mission/src/voice/fake_engine.ts
---

Decided: engine.ts is the main-thread queue (one job at a time, E_VOICE_OFF when enginePackReady(dir) is false, close() terminates the worker); engine_worker.ts loads sherpa-onnx 2.0.3 from the pack folder with createRequire and builds SenseVoice (useInverseTextNormalization 1, language auto) plus Kokoro multi-lang (lexicon-us-en + lexicon-zh, rule fsts, speaker ids KOKORO_VOICES en 3 af_heart, zh 47 zf_xiaoxiao; mixed text uses the zh voice). TTS runs per sentence via splitSentences. Tests use a fake worker .mjs, so no model is loaded in unit tests. Measured with scripts/voice-bench.mjs --quick on this Linux dev box (load average 12-16, so noisy): speech-to-text 1.2-1.4 s per 5 s of audio (target 0.6), first TTS audio 8-10 s for one short sentence (target 0.5), real-time factor about 4.3, about 0.9 cores, 820 MB peak RSS. Round trip text was right in English and Chinese. Ruled out: more threads. The WASM build prints 'WASM does not support multi-threading. Changing num_threads from 2 to 1', so numThreads is ignored. Watch out: the WASM build cannot meet the speed targets even allowing for the load; this is the owner's native-addon decision. Node strips types only: no TS parameter properties or enums in files a Worker loads. The bench exits 0 PASS, 1 FAIL, 2 cannot run. sherpa-onnx 2.0.3 ignores Kokoro dataDir/dict (jieba dict dir is hard-coded empty in the WASM build).
