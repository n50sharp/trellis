---
title: "Voice node is listen-only: Kokoro and spoken replies removed (R90)"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_b49ed9ca
cost: { minutes: 1, tokens: 3448 }
id: l-b27407b0
scope: repo
status: active
replaces: l-c029bde6
src: agent
touches:
  - aux/packages/mission/src/voice/assets.ts
  - aux/packages/mission/src/voice/engine.ts
  - aux/packages/mission/src/voice/engine_worker.ts
  - aux/packages/mission/src/voice/server.ts
  - aux/packages/mission/src/voice/protocol.ts
  - aux/packages/mission/src/voice/fake_engine.ts
  - aux/packages/mission/src/voice/r90.test.ts
  - aux/packages/mission/src/voice/engine.test.ts
  - scripts/voice-bench.mjs
  - THIRD_PARTY_NOTICES.md
---

Decided: the pack no longer has a tts group. VOICE_FILES (assets.ts) lost the Kokoro entry; the sherpa-onnx engine pin keeps sherpa-onnx-tts.js in its keep list so size and SHA-256 stay as pinned. engine.ts has no tts(), TtsOptions, KOKORO_VOICES, chooseVoice or splitSentences; engine_worker.ts builds only the SenseVoice recognizer. server.ts answers any 'say' frame with E_UNAVAILABLE ('Spoken replies use the browser voice.') and keeps the socket open; 'interrupt' is a no-op kept for older pages. assets.voiceStatus returns tts:false always and available needs engine+stt+web. Ruled out: hard-coding tts:false in server.status() - aux-node/src/wire_voice.test.ts (not in this card's owns) mocks packStatus with tts:true and expects ready/status tts:true, so status() still passes s.tts through (false on every real pack). Ruled out: synthesising audio for voice-bench - it now feeds STT synthetic speech-like clips (speechLikeClip), so it measures speed only, not accuracy. Watch out: when wire_voice.test.ts is next owned, change its PACK to tts:false and drop the pass-through. This replaces the earlier version, which listed too few touched files.
