---
title: A bare Stop halts a mission run at any step; a page-state step is never confirmed by a chat post
author: Heng
date: 2026-12-06
branch: v1012-run
id: l-2a8ef950
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/steps.ts
---

R146 (effibit01 Changi, m-01M967THKPASYBYD3T34S525BF). Decided: mission/src/runner/run.ts MissionRunner.steer sends a bare Stop (BARE_STOP_RE) for a known run straight to #halt, the same path stopTask/archive uses, so the paused question, the watch or the step's agent turn ends and #runSteps returns owner_stopped before the next step. #halt now also calls run.cutTurn, which #stepTurn sets, so a planned step does not wait for a cancelled turn that never comes back. Before, a bare Stop mid-step only counted after a doubted step (D109b) and otherwise went to the agent as a steer note, so steps 4-6 still ran. Watch out: #halt does not cancel the turn itself while a watch runs (the watch's stop cancels its reading turn; R112e test wants exactly one cancel). Decided: steps.ts chatOnlyStep returns false when pageStateStep matches (switch/turn on/select/open/move the map, ON/OFF, selected, highlighted, in view, is open...; 'shown in the chat' does not count). 'say that in the chat line' made 'switch the Live Flights layer ON' chat-only, so it was confirmed by the agent's reply while the page read OFF. Ruled out: dropping the 95cffa25 shortcut (report steps like 'Post the result in the chat' still need it). Also: a chat-only reply that ends 'Step done: no' is not a confirmation.
