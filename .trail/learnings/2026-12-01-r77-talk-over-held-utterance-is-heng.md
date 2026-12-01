---
title: "R77 talk-over: held utterance is released on the next task; barge-in needs 250 ms on every path"
author: Heng
date: 2026-12-01
branch: main
id: l-f6efe6f4
scope: repo
status: active
replaces: l-e5aaea6b
src: agent
touches:
  - aux/packages/mission/static/assist-panel.test.mjs
  - aux/packages/mission/static/voice-barge.test.mjs
  - aux/packages/mission/static/voice.mjs
---

decided: voice.mjs onAgentBusy(false) releases a held utterance with setTimeout(0) and re-checks busy/stopped then; teardown clears that timer. Barge-in is decided only by the 250 ms loud-frame counter in onFrameProcessed (with or without MicVAD.setOptions); onSpeechStart never barges in. ruled out: releasing synchronously - assist-panel submitPrompt calls emitAgentBusy(false) before it pushes and speaks the reply, so the held question re-entered submitPrompt, set pendingSpokenReply, and its answer was never spoken (log showed Q2 above the answer to Q1). watch out: the panel test 'BOTH replies are spoken' fails if the fake voice releases synchronously; keep the release async.
