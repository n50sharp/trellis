---
title: "R77 voice: working-on-it ack, tool status, and SpeechTiming announcements"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_b54c5a82
id: l-dd0bccea
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice-work.test.mjs
  - aux/packages/mission/static/voice.mjs
---

Decided: In aux/packages/mission/static/voice.mjs, implement the 3 s Working on it. / 正在处理。 ack via browser speechSynthesis (speakBrowserLine) instead of server Kokoro TTS, update .assist-voice-status directly in onToolStatus alongside onState('thinking', 'Using <tool>...') since assist-panel.mjs setVoiceUi ignores reason on non-error states, and gate onAnnouncement with isSpeechTimingQuiet (all 5 guards false, <=5 s snapshot, 700 ms voiced hangover, 30 s recovery, 2 min expiry, once-only requeue on barge-in, in-memory receipts). Ruled out: editing assist-panel.mjs (not in owns:). Watch out for: unref()ing internal timers so node --test doesn't hang when tests don't call stop(), and marking internal utterances in internalUtterances WeakSet so acks/announcements don't overwrite lastHeard for barge-in.
