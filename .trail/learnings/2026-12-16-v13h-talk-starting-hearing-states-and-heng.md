---
title: V13H Talk starting/hearing states and 20s/30s startup timeouts
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_e03b6412
id: l-7f933550
scope: repo
status: active
src: agent
---

Decided: (1) assist-panel.mjs mountAssist tracks voiceReady (reset in startTalking/stopTalking and set true once onState emits a non-starting state), sets setVoiceUi('starting') -> 'Starting voice...' on Talk click until ready, maps 'hearing you' -> 'Hearing you', and uses idleVoiceState() so typed messages or no-voice notices while starting never flip the label to 'Listening'. (2) voice.mjs createVoice emits setState('starting') at the top of start(), keeps mute() from switching to 'listening' while state==='starting', starts a 20 s READY_TIMEOUT_MS timer on ws open (not on click, so slow asset loads don't trip it) calling teardown('error', 'Voice did not start on this machine. Try again.'), clears readyTimer on ready/error/teardown, and tears down on startup error frames. (3) voice/server.ts createVoiceServer getEngine() caps makeEngine() at 30 s (ENGINE_START_MS = 30_000), clears engineP so later hellos retry, closes a late-resolving engine, supports immediate server.close() cancellation, and sends E_ENGINE with onError Error('voice engine start timed out after 30 s'). Ruled out: adding a new VoiceServerOptions timeout option (no-new-option rule; server.test.ts uses t.mock.timers), counting client 20 s from click instead of socket open, or server heartbeat frames. Watch out for: VT3 silent-mic hint, VT4 asset prefetch, VT5 docs, side-panel Talk (v13q-v13s), and speech engine choice (K56) are NOT done here (out of scope).
