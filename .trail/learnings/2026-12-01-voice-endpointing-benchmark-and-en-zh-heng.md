---
title: Voice endpointing benchmark and EN/ZH VAD tuning
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_bd4ebdb1
id: l-568c54aa
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice.mjs
---

Decided: ported hermes-talk endpointing benchmark as pure integer-ms arithmetic (evaluateEndpointing, simulateVadReceipts, runEndpointingBenchmark in aux/packages/mission/src/voice/endpointing.ts) using 32 ms Silero frame steps; set VAD_BY_LANG in aux/packages/mission/static/voice.mjs to en={redemptionMs:750,minSpeechMs:150,preSpeechPadMs:250} (p50=768ms, p95=798ms) and zh={redemptionMs:650,minSpeechMs:120,preSpeechPadMs:200} (p50=694ms, p95=702ms) with 0 premature cutoffs on pauses up to 600 ms. Ruled out: adding redemptionMs/preSpeechPadMs directly into VAD_BASE because static/voice-barge.test.mjs asserts exact deepEqual on vad.setOptions(VAD_BASE) during echo-guard toggles; instead vadOptionsForLang(lang) merges VAD_BASE with VAD_BY_LANG only at MicVAD.new. Watch out: keep VAD_BASE and VAD_WHILE_SPEAKING keys minimal unless voice-barge.test.mjs is updated in tandem.
