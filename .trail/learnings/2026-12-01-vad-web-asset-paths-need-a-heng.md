---
title: vad-web asset paths need a trailing slash and model v5
author: Heng
date: 2026-12-01
branch: main
id: l-8600816a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice.mjs
  - aux/packages/mission/static/voice.test.mjs
---

Decided: voice.mjs passes baseAssetPath/onnxWASMBasePath as '<assetsBase>/' and model:'v5' to MicVAD.new. vad-web 0.0.31 and onnxruntime-web join the base with a bare file name (no '/' added), so '/mission/api/voice/assets' produced '/mission/api/voice/assetsort-wasm-simd-threaded.mjs' and Talk failed with 'no available backend found'. vad-web defaults to model 'legacy' (silero_vad_legacy.onnx), but the voice pack (src/voice/assets.ts) ships only silero_vad_v5.onnx and VAD_FRAME_MS=32 already assumes v5 frames. Watch out: voice.test.mjs used to assert the slash-less path, which locked the bug in; found live on ryzen 1 Dec 2026.
