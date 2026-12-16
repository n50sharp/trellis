---
title: "V13I Talk silent-mic hint, asset prefetch, and troubleshooting docs"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_93cd0f25
id: l-a22c707b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/assist-panel.mjs
  - aux/packages/mission/static/voice.mjs
  - docs/voice.md
---

Decided: voice.mjs startMicMonitor() polls AnalyserNode on the mic stream every 250ms after ready and calls onError with 'No sound from the microphone. Check the input device.' after 8s of silence (<0.005 RMS), while assist-panel.mjs passes onError so Talk stays on. assist-panel.mjs loadVoiceStatus() calls prefetchVoiceAssets() once when available (bundle.min.js, silero_vad_v5.onnx, ort-wasm-simd-threaded.wasm) with no getUserMedia or WebSocket. docs/voice.md adds 'Talk does nothing'. Ruled out: calling setState('error') for silent mic because assist-panel.mjs turns talking=false on error state. Watch out: silence timer resets while muted.
