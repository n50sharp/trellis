---
title: Voice licence notices and user guide (four pack files after R90)
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_b49ed9ca
cost: { minutes: 1, tokens: 3448 }
id: l-f1df8aa4
scope: repo
status: active
replaces: l-9a473dae
src: agent
touches:
  - aux/packages/mission/src/voice/assets.ts
  - aux/packages/mission/src/voice/notices.test.ts
  - THIRD_PARTY_NOTICES.md
  - docs/voice.md
---

Decided: THIRD_PARTY_NOTICES.md has notices for hermes-talk (MIT, SmokeDev, voice-player.mjs/voice.mjs/endpointing.ts), hermes-jev (MIT, Steve Darlow, agent-runtime/src/fast_privacy.ts), and all four VOICE_FILES entries in assets.ts (sherpa-onnx 2.0.3, SenseVoiceSmall 2024-07-17 with 'SenseVoiceSmall by FunASR/FunAudioLLM', vad-web 0.0.31, Silero VAD v5, onnxruntime-web 1.22.0). Kokoro-82M was removed from both the pack and the notices by R90. docs/voice.md says spoken replies use the browser speechSynthesis and listening is browser Silero VAD plus server SenseVoice. notices.test.ts keeps VOICE_FILES licences in sync with the notices file. Ruled out: document-only change without a test. Watch out: assets.ts uses 'licence' (British spelling).
