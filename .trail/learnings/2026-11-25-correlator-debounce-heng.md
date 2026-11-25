---
title: correlator debounce
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_9e699407
cost: { minutes: 2, tokens: 39102 }
id: l-07399a98
scope: repo
status: active
src: agent
---

createCorrelator in trust/correlate.ts: per-mission 30s debounce timer (debounceMs dep for tests), one running turn per mission with a re-schedule if events arrive meanwhile; idle() flushes timers for tests. Bad JSON dropped, no retry. Recs filtered by modeOf(mission, minion)==advisor. Kept onFinding from the stub besides onEvent.
