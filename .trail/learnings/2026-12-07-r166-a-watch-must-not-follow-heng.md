---
title: "R166: a watch must not follow old or frozen data"
author: Heng
date: 2026-12-07
branch: v1014-r166
id: l-66215e41
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/runner/run.ts#runWatch"
  - "aux/packages/mission/src/plan/command_step.ts#createCommandWay"
  - "aux/packages/mission/src/runner/steps.ts#notLiveLine"
---

Cause (Ryzen v1.0.13, Test Mission 3): the watch only compared this check's detail text with the last one, so a track whose newest point was stamped 12:57:37Z (an hour old, never moving) read 'following QFA2' then 'no change' for 10 minutes; step 3 had also picked QFA2 from data stamped 12:32:59Z. Decided: freshness is judged from the data's own time, not from whether the text changed. fresh.ts is the one place that reads a time (ISO, epoch s/ms, 'at HH:MM:SSZ') and words the age; WatchReading.at_ms carries the command's time, and the runner falls back to the time in the detail text (agent/page readings). Old = older than staleAfterS (default 300, env KHEIRA_STALE_AFTER_S); frozen = same target+detail over 3 checks for something that moves (a stamp or 'position N'; never 'on the ground'). Not-live data gets notLiveLine (never 'following', never 'no change'), ONE other try per stretch (StepPort.watchRefresh = the find command run again for a fresh pick other than the old target, else the agent reads the live page via #watchViaAgent's notLive prompt), then it counts as a miss: the second in a row asks the owner (watchStaleQuestion). A watch ending on not-live data is not confirmed. direct() prefers fresh rows when picking and re-asks once when the pick is old. Ruled out: treating a record with NO time as old (most apps give none; unknown stays live); changing watchRead/watchCommand signatures (at_ms is optional). Watch out: the frozen rule needs a stamp or the word 'position' in the detail, so plain page text that legitimately stays the same is never called frozen; judge() is pure over (reading, sameRun) and the counters are updated by #runWatch only.
