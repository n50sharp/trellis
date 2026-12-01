---
title: R77 browser voice client and gapless PCM player
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_de515dbb
id: l-0ea44174
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice-player.mjs
---

Decided: implemented createVoicePlayer in aux/packages/mission/static/voice-player.mjs (24 kHz AudioContext, gapless max(currentTime, nextTime) scheduling, generation counter, stop() halting all active sources, stateful linear resampler carrying boundary sample and phase across chunks when AudioContext falls back from 24 kHz) and createVoice + splitSentences + float32ToInt16Base64 in aux/packages/mission/static/voice.mjs (classic script load of <assetsBase>/bundle.min.js for vad.MicVAD, trellis-voice.v1 WebSocket, guarded teardown on stop/error, textContent-only with no innerHTML). Ruled out: adding any npm dependency for VAD/ONNX or splitting on decimal dots. Watch out: @trellis/mission runs only src/**/*.test.ts, so static/*.test.mjs must be bridged from src/ui/voice.static.test.ts.
