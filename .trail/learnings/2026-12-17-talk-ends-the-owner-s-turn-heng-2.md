---
title: "Talk ends the owner's turn after 2 s of silence, and only a real browser proves it"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_c2e60fe6
cost: { minutes: 13, tokens: 81539 }
id: l-c2815dd6
scope: repo
status: active
replaces: l-5f765d97
src: agent
touches:
  - aux/packages/mission/static/voice.mjs
  - scripts/v131a_pause_gate.mjs
  - docs/98-v131a-talk-end-of-speech-2s.md
---

## Decided
The silence window that ends the owner's turn is 2000 ms for en, zh and auto (owner request, 17 Dec: processing started before he finished his sentence). The only product change is redemptionMs in VAD_BY_LANG, aux/packages/mission/static/voice.mjs:17-19, which vadOptionsForLang (voice.mjs:23) hands to vad-web MicVAD.new. The end-to-end proof is scripts/v131a_pause_gate.mjs (real Agent Chat page, this checkout's voice files, fake mic): on the old values a 1.5 s pause sends 2 utts and the status reads Thinking mid-pause; with 2000 it sends 1 utt and reads Hearing you; a 2.4 s pause sends 2 with both.

## Tried and ruled out
A unit test alone: the timer runs inside vad-web, so our tests can only assert the number handed over and that we send the utt on onSpeechEnd (voice.mjs:1048). Judging the gate by the page-clock pause alone: Chrome's fake mic drops and stretches audio, and a correct build sent 1 utt for the 2.4 s case while the page clock read 3.1 s. The gate now counts the frames under 0.35 that vad-web processed (silenceSeenMs) and returns NOT MEASURED (exit 2, rerun) when they are on the wrong side of 2 s.

## Watch out
- The gate is run by hand: it needs a live voice server, Chrome, ffmpeg and speech WAVs, and is NOT wired into any merge or release script.
- Every turn now starts processing about 2 s after the owner stops. A slower-feeling reply is this window, not STT.
- float32ToInt16Base64 (voice.mjs:84) cuts an utterance at MAX_UTT_SAMPLES (30 s, voice.mjs:6) with no warning. More speech merges into one utt now, so the tail of a long turn is easier to lose. Not changed by this work.
