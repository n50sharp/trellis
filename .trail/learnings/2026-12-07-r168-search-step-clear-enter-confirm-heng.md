---
title: "R168 search step: clear + Enter, confirm by the map; STALE+count is on; no reload or cards mid-step"
author: Heng
date: 2026-12-07
branch: v1015-r168
id: l-a2057bf7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/chat/project.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/types.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/step_check.ts
  - aux/packages/mission/src/runner/steps.ts
  - aux/packages/pane/src/controller/act.ts
---

Decided: a skill run for a place-in-view step gets ReplayOptions.search (set by run.ts from isPlaceStep): every typed box is cleared (type clear:true) and the last type step gets submit:true unless the skill presses Enter itself (replay.ts). Skill steps for such a step are confirmed only by step_check.placeEvidence (map near the place, or position moved since before the step), never by the open dropdown or the skill's own 'confirmed'. STALE with a number counts as ON in step_check (staleOn); the agent's 'Step done: no' veto stays. Mission pane acts refuse F5/Ctrl+R/reload (act.ts missionReloadRefusal, keyed on the pane stamp mission_id; owner chat turns exempt). projectChat drops mission_recommendation events and holds findings while a 'Step n of m' progress line is open for the task (until task_result/task_blocked). Ruled out: dropping Advisor-mode pane drafts at the source (they are the Advisor feature). Watch out: skill place steps with no position readout on the page are now unconfirmed and fall to the agent try.
