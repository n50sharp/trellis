---
title: "Voice node is listen-only: Kokoro dropped (R90)"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_b49ed9ca
cost: { minutes: 7, tokens: 151849 }
id: l-c029bde6
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/voice/assets.ts
  - aux/packages/mission/src/voice/r90.test.ts
  - aux/packages/mission/src/voice/engine_worker.ts
  - scripts/voice-bench.mjs
  - aux/packages/mission/src/voice/engine.test.ts
  - THIRD_PARTY_NOTICES.md
---

Decided: the pack no longer has a tts group. VOICE_FILES (assets.ts) lost the Kokoro entry; the sherpa-onnx engine pin keeps sherpa-onnx-tts.js in its keep list so size and SHA-256 stay as pinned. engine.ts has no tts(), TtsOptions, KOKORO_VOICES, chooseVoice or splitSentences; engine_worker.ts builds only the SenseVoice recognizer. server.ts answers any 'say' frame with E_UNAVAILABLE ('Spoken replies use the browser voice.') and keeps the socket open; 'interrupt' is a no-op kept for older pages. assets.voiceStatus returns tts:false always and available needs engine+stt+web. Ruled out: hard-coding tts:false in server.status() - aux-node/src/wire_voice.test.ts (not in this card's owns) mocks packStatus with tts:true and expects ready/status tts:true, so status() still passes s.tts through (false on every real pack). Ruled out: synthesising audio for voice-bench - it now feeds STT synthetic speech-like clips (speechLikeClip), so it measures speed only, not accuracy. Watch out: when wire_voice.test.ts is next owned, change its PACK to tts:false and drop the pass-through. The npm/GitHub pins for other files and the browser code (static/voice.mjs) are unchanged.
