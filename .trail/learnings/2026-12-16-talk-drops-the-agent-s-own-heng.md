---
title: "Talk drops the agent's own spoken reply by comparing the transcript with what was audible"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_2f5f01b7
cost: { minutes: 3, tokens: 74995 }
id: l-f02e33a0
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice-echo.mjs
---

## Decided
voice.mjs asks createEchoGuard (static/voice-echo.mjs) about each capture before a transcript is posted. The check is fixed at onSpeechEnd (echoChecks, by utt id) because the transcript arrives seconds later. It compares with what was audible (utterance onstart to onend/onerror, wrapped in the existing synth.speak wrapper): 5 s back for a barge-in, 3 s for a plain capture. isTtsEcho is the hermes-agent guard (difflib ratio >= 0.6, window match from 10 chars).
An echo can run on past the barge-in cut, so a barged capture is also compared with heard plus the queued sentences (queuedAtBarge), by whole-text ratio only.
A capture under 10 characters that starts within 1 s of playback is dropped as room tail (HOLD_MS).

## Tried and ruled out
Comparing a barged transcript with the audible text alone: on the Ryzen harness the barge-in fires in sentence 1 while the transcript holds all three sentences, so it did not match.
hermes-talk's 300-700 ms hold: the tail reached the detector 750 ms after the reply ended.
A window match over the queued, never-heard sentences: it would drop short real interruptions.

## Watch out
The guard is text similarity. A real message that nearly repeats the reply, said within the window, is dropped, as is a real capture under 10 characters in the first second.
NOT done in this branch: voice-echo.mjs is not in the two minion static allowlists (PAGES in aux-node/src/minion_pages.ts, the static regex in mission/src/minionui/ui.ts), both outside the card's owned files. Until both name it, the import in voice.mjs is a 404 on minion pages and assist-panel.mjs cannot load there. Any new module imported by voice.mjs needs both entries.
