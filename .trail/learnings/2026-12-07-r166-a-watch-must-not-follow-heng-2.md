---
title: "R166: a watch must not follow old or frozen data (FALLBACK is working)"
author: Heng
date: 2026-12-07
branch: v1014-r166
id: l-0b010a60
scope: repo
status: active
replaces: l-66215e41
src: agent
touches:
  - "aux/packages/mission/src/runner/run.ts#runWatch"
  - aux/packages/mission/src/runner/fresh.ts
  - "aux/packages/mission/src/plan/command_step.ts#createCommandWay"
  - "aux/packages/mission/src/runner/steps.ts#notLiveLine"
---

Cause: the watch only compared this check's text with the last one, so a track stamped 12:57:37Z (an hour old, never moving) read 'following QFA2' then 'no change' for 10 minutes; step 3 also picked QFA2 from data stamped 12:32:59Z. Decided: freshness comes from the data's OWN time, never from the text changing and never from a FALLBACK/backup-feed label (owner: 'Fallback is still working, not no live feed'). fresh.ts is the one place that reads a time (ISO, epoch s/ms, 'at HH:MM:SSZ') and words the age; WatchReading.at_ms carries the command's time, the runner falls back to a time in the detail text. Old = older than staleAfterS (default 300, env KHEIRA_STALE_AFTER_S); frozen = same target+detail over 3 checks for something that moves. Such data gets notLiveLine ('the data is from 12:57Z, over an hour old, so this is not current'; never 'following', never 'no change', never 'failed' or 'no live feed'; the line drops FALLBACK words), ONE other try per stretch (StepPort.watchRefresh: find command again for a fresh pick, else #watchViaAgent with the notLive prompt), then two misses ask the owner (watchStaleQuestion). Such a watch is not confirmed. direct() prefers fresh rows and re-asks once when the pick is old. Ruled out: calling a record with NO time old (unknown stays live); judging by FALLBACK text. Watch out: frozen needs a stamp or 'position N' in the detail; judge() is pure over (reading, sameRun), #runWatch owns the counters; tests that use real timestamps must pin ports.now (command_view.test.ts).
