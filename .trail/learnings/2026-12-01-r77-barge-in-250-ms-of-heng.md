---
title: "R77 barge-in: 250 ms of loud speech on the setOptions path too"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_067c1bbb
cost: { minutes: 2, tokens: 42205 }
id: l-eb328e46
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice.mjs
  - aux/packages/mission/static/voice-barge.test.mjs
---

decided: voice.mjs counts loud time in onFrameProcessed (>= raised bar, 32 ms frames, 250 ms in a row) for barge-in whether or not MicVAD has setOptions; onSpeechStart never barges in. ruled out: barging in on onSpeechStart after setOptions raised the bar - vad-web 0.0.31 fires SpeechStart on the first frame over positiveSpeechThreshold (~32 ms); minSpeechMs only gates SpeechRealStart/misfire, so one loud echo frame stopped the reply. watch out: tests must drive barge-in with talkOver(env) (start + 8 loud frames), not onSpeechStart alone. Orchestrator fix after review cycle 2/2 (t_067c1bbb).
