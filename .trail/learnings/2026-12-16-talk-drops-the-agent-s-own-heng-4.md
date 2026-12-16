---
title: "Talk drops the agent's own spoken reply by comparing the transcript with what was audible"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_2f5f01b7
cost: { minutes: 1, tokens: 3300 }
id: l-e4192b85
scope: repo
status: active
replaces: l-d620d590
src: agent
touches:
  - aux/packages/mission/static/voice-echo.mjs
---

## Decided
createEchoGuard in aux/packages/mission/static/voice-echo.mjs records what is audible from utterance onstart to onend/onerror. voice.mjs fixes the check at onSpeechEnd (echoChecks), since the transcript arrives seconds later. A plain capture is compared with the last 3 s of audible text, a barged one with the last 5 s, and also whole-text-only with heard plus queuedAtBarge.
Room tail: a plain capture that starts within HOLD_MS (2000 ms) after audible playback is dropped when the transcript is one or two words or under 12 characters, whatever it says (isShortPhrase). Words are counted with Intl.Segmenter, because a Chinese sentence has no spaces.

## Ruled out
A text match for the tail: the measured tail was transcribed as 'Cdinell.', which matches nothing. A 700 or 1000 ms hold: the tail capture started 750 ms after the reply in one run and 1200 ms in another.

## Watch out
- The owner's own short answer ('yes', 'no') is dropped in the 2 s after a reply. Accepted by owner decision.
- A real message that nearly repeats the reply within 3 to 5 s is dropped.
- docs/v1.3.0/k60/echo_e2e.mjs as committed cannot judge this code: its speechSynthesis stub never calls utterance.onstart (so nothing is audible and a cut reply's echo is posted) and it loads the installed voice.mjs. Make the stub call onstart and route static/voice.mjs and static/voice-echo.mjs to the branch files first.
- NOT done: no end-to-end echo run has completed on this code (tail, cut reply, four levels, control, real interruption). On 16 Dec 19:43-19:52 the Ryzen voice websocket closed with 1006 right after hello, on the installed page too. The guard is verified by unit tests only (voice-echo.test.mjs).
