---
title: The overlord builds the mission runner for steps assigned to the main machine
author: Heng
date: 2026-11-26
branch: acloop
id: l-baf85b55
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/missions.ts#localMissionRunner"
  - "aux/packages/aux-node/src/fleet.ts#startOverlord"
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/aux-node/src/fleet.test.ts
---

Live check on 0.9.14-ui: with the dispatch id and agent fixed, a mission step assigned to the main machine ran as a plain agent turn on the overlord TaskRunner (fleet.ts selfRunner) and went to review at once: no app pane opened, no pane_action, no approval. Cause: only a minion built the T107 mission runner (missions.ts startMinion); the overlord selfRunner had no runner/hook. Decided: missions.ts localMissionRunner (runner, onTask hook, finding handlers) is shared; startOverlord builds it when ctx.appHost exists (the pane controller) with a no-op progress sender (no minion to send progress to), returns runner/hook/handlers, and fleet.ts startOverlord wraps selfRunner with ctx.missionRunner agents(), sender() and storeResult() exactly as startMinion does. Watch out: the onTask hook is process-wide and every TaskRunner calls it; the overlord has only the self runner, so no other task is wrapped. The task.steer subscription stays minion only (steer is sent to minions).
