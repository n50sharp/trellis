---
title: Voice licence notices and user guide
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_f92f71e0
id: l-9a473dae
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/voice/assets.ts
  - THIRD_PARTY_NOTICES.md
---

Decided: added notices for hermes-talk (MIT, SmokeDev, voice-player.mjs/voice.mjs/endpointing.ts), hermes-jev (MIT, Steve Darlow, agent-runtime/src/fast_privacy.ts), and all five VOICE_FILES entries in aux/packages/mission/src/voice/assets.ts (sherpa-onnx 2.0.3, SenseVoiceSmall 2024-07-17 with 'SenseVoiceSmall by FunASR/FunAudioLLM', Kokoro-82M v1.0, vad-web 0.0.31, Silero VAD v5, onnxruntime-web 1.22.0), plus plain-language docs/voice.md reflecting browser speechSynthesis for spoken replies and browser Silero VAD + server SenseVoice STT for listening. Ruled out: document-only change without test; wrote notices.test.ts first so VOICE_FILES licences stay in sync with THIRD_PARTY_NOTICES.md. Watch out: assets.ts uses 'licence' (British spelling) and Kokoro relPath uses v1_0 while docs use v1.0.
