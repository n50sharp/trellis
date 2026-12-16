---
title: "Talk drops the agent's own spoken reply by comparing the transcript with what was audible"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_2f5f01b7
cost: { minutes: 13, tokens: 23096 }
id: l-d3513777
scope: repo
status: active
replaces: l-f02e33a0
src: agent
---

## Decided
createEchoGuard (static/voice-echo.mjs) records what is audible from utterance onstart to onend/onerror. voice.mjs fixes the check at onSpeechEnd (echoChecks), since the transcript arrives seconds later. A barged capture is also compared, whole text only, with heard plus queuedAtBarge, because an echo runs on past the cut. A window match over unheard sentences would drop short real interruptions.

## Watch out
- voice-echo.mjs is NOT in the minion static allowlists (PAGES in aux-node minion_pages.ts, the regex in mission minionui/ui.ts). Until both name it, assist-panel.mjs cannot load on minion pages.
- The k60 harness speech stub never fires onstart, so nothing is audible there and the cut run posts its echo. Make the stub call u.onstart before judging the guard with it.
- HOLD_MS is 1000 and does not always cover the room tail: the capture started 750 ms after the reply in one run and 1200 ms in another, and the second was posted.
- A real message that nearly repeats the reply within 3 to 5 s is dropped.
