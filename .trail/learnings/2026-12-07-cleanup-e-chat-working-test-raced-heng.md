---
title: cleanup e) chat_working test raced a 400 ms real limit
author: Heng
date: 2026-12-07
branch: v1013-flaky
id: l-f654f3a7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/cleanup_stores_wiring.test.ts
---

Flaky case e) in aux-node cleanup_stores_wiring.test.ts: missions.ts chats() judges running_turn with Date.now() - since_ms < chatTurnLimitMs, and the test used a real 400 ms limit with sleep(150)/sleep(500). On a loaded Ryzen run the assist ask had not marked the chat working yet (or the 400 ms was already gone), so working() was false. Code has no race; test fixed: limit 60 s, poll until working() is true, then jump the clock past the limit with mock.timers Date only (node:test). Watch out: wire_ui_overlord.ts chatTurns since_ms uses deps.work.now ?? Date.now, so a mocked Date moves both sides; enable the mock only AFTER the turn started so since_ms is real.
