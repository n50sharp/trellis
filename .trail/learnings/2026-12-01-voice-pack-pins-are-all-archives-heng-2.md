---
title: Voice pack pins are all archives; four pins after R90
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_b49ed9ca
cost: { minutes: 1, tokens: 3448 }
id: l-cece54a2
scope: repo
status: active
replaces: l-d4f48514
src: agent
touches:
  - scripts/fetch-voice.sh
  - scripts/fetch-voice.test.sh
  - scripts/voice-pack.sh
  - aux/packages/mission/src/voice/assets.test.ts
  - aux/packages/mission/src/voice/assets.ts
---

Decided: the voice pack is 4 pins in mission/src/voice/assets.ts VOICE_FILES (sherpa-onnx 2.0.3 npm tgz, SenseVoice int8 2024-07-17 tar.bz2, vad-web 0.0.31 tgz, onnxruntime-web 1.22.0 tgz = the version vad-web's bundle contains). R90 removed the Kokoro pin (183 MB). Size+sha256 are of the DOWNLOADED archive; fetch-voice.sh unpacks, keeps only archive.keep (trailing / = whole folder) under <dest>/<relPath>/ and writes .voice-pin '<sha256> <size>'. voiceStatus/verify trust that marker plus presence of each kept file (the archive is gone, so extracted files are not individually hashed). Manifest is 7 TSV columns with '-' placeholders because bash read with a tab IFS collapses empty fields; base-url means <base>/<basename of url> since pins come from different hosts. Ruled out: importing sherpa-onnx/vad-web by package name or editing package.json (card forbids); importing memory/model-files.ts state-dir code (mission does not depend on @trellis/memory, so the few lines are copied: TRELLIS_AUX_STATE, then OS default). Watch out: TRELLIS_VOICE_MANIFEST (tests only) replaces the pin list in fetch-voice.sh; changing a pin means updating size, sha256 and keep together and re-running voice-pack.sh; the pack is now roughly 257 MB unpacked (was ~440 MB). Licences: sherpa-onnx Apache-2.0, SenseVoice FunASR Model License v1.1 (attribution), vad-web ISC + Silero MIT, onnxruntime-web MIT.
