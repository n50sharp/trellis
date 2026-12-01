---
title: Voice pack pins are all archives; folder marker ties unpacked files to the pin
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_6855ae23
cost: { minutes: 12, tokens: 104257 }
id: l-d4f48514
scope: repo
status: active
src: agent
touches:
  - scripts/fetch-voice.sh
  - scripts/fetch-voice.test.sh
  - scripts/voice-pack.sh
  - aux/packages/mission/src/voice/assets.test.ts
  - aux/packages/mission/src/voice/assets.ts
---

Decided: R77 voice pack = 5 pins in mission/src/voice/assets.ts VOICE_FILES (sherpa-onnx 2.0.3 npm tgz, SenseVoice int8 2024-07-17 tar.bz2, kokoro-int8-multi-lang-v1_0 tar.bz2, vad-web 0.0.31 tgz, onnxruntime-web 1.22.0 tgz = the version vad-web's bundle contains). Size+sha256 are of the DOWNLOADED archive; fetch-voice.sh unpacks, keeps only archive.keep (trailing / = whole folder) under <dest>/<relPath>/ and writes .voice-pin '<sha256> <size>'. voiceStatus/verify trust that marker plus presence of each kept file (the archive is gone, so extracted files are not individually hashed). Manifest is 7 TSV columns with '-' placeholders because bash read with a tab IFS collapses empty fields; base-url means <base>/<basename of url> since pins come from different hosts. Ruled out: importing sherpa-onnx/vad-web by package name or editing package.json (card forbids); importing memory/model-files.ts state-dir code (mission does not depend on @trellis/memory, so the few lines are copied: TRELLIS_AUX_STATE, then OS default). SenseVoice 2025-09-09 and Kokoro v1.1 exist but 2024-07-17 and v1.0 (better English voices) were chosen as the proven pair. Watch out: TRELLIS_VOICE_MANIFEST (tests only) replaces the pin list in fetch-voice.sh; changing a pin means updating size, sha256 and keep together and re-running voice-pack.sh; real pack is ~303 MB gz, ~459 MB unpacked (int8 onnx does not compress). Licences: sherpa-onnx Apache-2.0, SenseVoice FunASR Model License v1.1 (attribution), Kokoro Apache-2.0, vad-web ISC + Silero MIT, onnxruntime-web MIT.
