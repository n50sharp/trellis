---
title: "Talk drops the agent's own spoken reply by comparing the transcript with what was audible"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_2f5f01b7
cost: { minutes: 5, tokens: 16976 }
id: l-d620d590
scope: repo
status: active
replaces: l-d3513777
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/minionui/ui.ts
---

## Decided
createEchoGuard (static/voice-echo.mjs) records what is audible from utterance onstart to onend/onerror, because only text that was really played can come back through the mic. voice.mjs fixes the check at onSpeechEnd (echoChecks), since the transcript arrives seconds later. A barged capture is also compared, whole text only, with heard plus queuedAtBarge, because an echo runs on past the cut. No window match over unheard sentences, otherwise short real interruptions would be dropped. voice-echo.mjs is served on minion pages through PAGES in aux-node minion_pages.ts and the static regex in mission minionui/ui.ts.

## Watch out
- NOT done: in the one Ryzen harness run after the fix, the realistic-stop (cut) run and the tail run each still posted 1 echo; the card requires 0.
- The k60 harness speech stub never fires onstart, so nothing is audible there, which is why the cut run posted. Make the stub call u.onstart before judging the guard with it; that has not been run end to end.
- HOLD_MS is 1000 (the card said 300-700) because a tail was measured at 750 ms, and it still does not always cover the room tail: the posted tail capture started 1200 ms after the reply.
- A real message that nearly repeats the reply within 3 to 5 s is dropped, because the guard is text similarity.
