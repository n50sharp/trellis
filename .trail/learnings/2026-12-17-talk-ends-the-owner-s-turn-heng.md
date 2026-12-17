---
title: "Talk ends the owner's turn after 2 s of silence, and only a real browser proves it"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_c2e60fe6
cost: { minutes: 14, tokens: 127131 }
id: l-5f765d97
scope: repo
status: active
src: agent
touches:
  - scripts/v131a_pause_gate.mjs
  - aux/packages/mission/static/voice.test.mjs
  - aux/packages/mission/static/voice.mjs
  - aux/packages/mission/static/voice-work.test.mjs
  - aux/packages/mission/static/talk-control.mjs
---

## Decided
The silence window that ends the owner's turn is 2000 ms for en, zh and auto (owner request, 17 Dec: processing started before he finished his sentence). The only product change is redemptionMs in VAD_BY_LANG, aux/packages/mission/static/voice.mjs:17-19, which vadOptionsForLang (voice.mjs:23) hands to vad-web MicVAD.new.

## Tried and ruled out
A unit test alone: the timer runs inside vad-web, so our tests can only assert the number handed over and that we send the utt on onSpeechEnd (voice.mjs:1048). The end-to-end proof is scripts/v131a_pause_gate.mjs (real Agent Chat page, this checkout's voice files, fake mic). On the old values a 1.5 s pause sent 2 utts and the status read Thinking mid-pause; with 2000 it sends 1 utt and reads Hearing you; a 2.4 s pause sends 2 both times. The gate is run by hand: it needs a live voice server, Chrome and speech WAVs, and is NOT wired into any merge or release script.

## Watch out
- The gate's 2.4 s case is not 2.0 s on purpose: the fake mic's playhead drifts against the page clock (measured pauses came out up to about 0.7 s longer than the silence written into the WAV).
- Every turn now starts processing at least 2 s after the owner stops (2.3 to 2.8 s after the last voiced frame in the passing run). A slower-feeling reply is this window, not STT.
- float32ToInt16Base64 (voice.mjs:84) cuts an utterance at MAX_UTT_SAMPLES (30 s, voice.mjs:6) with no warning. More speech merges into one utt now, so the tail of a long turn is easier to lose. Not changed by this work.
