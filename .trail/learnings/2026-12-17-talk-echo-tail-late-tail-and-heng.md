---
title: "talk echo tail: late tail and barge-in capture no longer post, echo alone no longer cuts the reply (v131b)"
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_20a11b02
cost: { minutes: 50, tokens: 166278 }
id: l-ce64535b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/voice.mjs
  - aux/packages/mission/static/voice-echo.mjs
  - aux/packages/mission/static/voice-echo.test.mjs
  - aux/packages/mission/static/voice.test.mjs
  - scripts/v131b_echo_tail_gate.mjs
  - aux/packages/mission/src/voice/server.ts
  - aux/packages/mission/static/talk-control.test.mjs
---

Decided: the end of the agent's own spoken reply came back as the owner's turn by two proven paths (Ryzen 10-run sweep, scripts/v131b_echo_tail_gate.mjs: 5 of 10 failed on main 91b29218): (a) a tail landing after the hold window (voice-echo.mjs HOLD_MS) was refused only if 10+ characters (MIN_FRAGMENT_LENGTH) and the lookback was 3000 ms, so +2.2 s and +3.0 s tails posted; (b) barged=true skipped the short-phrase hold (voice-echo.mjs !barged), so 'Card now.' posted at similarity 0.89. Separately echo alone cut the reply from the 250 ms loud counter at voice.mjs (before any transcript exists). Fixed in voice-echo.mjs and voice.mjs; gate 10/10 and mission accept 4241 pass on Ryzen. Ruled out: the audible ledger closing early (it closed at the right time in every run). Watch out: the real owner interruption ('Wait, stop...') must still cut and post (gate run 'owner'); fake mic WAVs are the K60 speech files, a different voice or room can change similarity numbers.
