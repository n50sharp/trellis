---
title: R203-D cancel reason and late progress debug log
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_ef40792e
id: l-8fe6ef17
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/fleet/src/dispatch/consume.ts
  - aux/packages/fleet/src/minion/intake.ts
  - aux/packages/fleet/src/queue/projection.ts
  - aux/packages/mission/src/chat/api.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/trust/run_approvals.ts
  - aux/packages/mission/static/chat-cards.mjs
---

Decided: (1) missions.ts taskCanceller(reason, by) logs info {msg:'mission run ended', mission_id, run, reason, by} once per cancelAll via ctx.log ?? writeLogLine and forwards reason to local?.cancelTask; (2) fleet/src/minion/intake.ts forwards TaskCancel.reason onto e.abort.abort(reason), run.ts extracts ctx.signal.reason into #halt/stopTask and runApprovals.cancelTask(task_id, reason) stores reason on RunApproval; chat/api.ts runApprovalMessage and static/chat-cards.mjs render 'Cancelled: <reason>'; (3) projection.ts openRun/progress and dispatch/consume.ts flag cancelled:true when a late report hits a run whose task ended blocked 'cancelled', so aux-node/fleet.ts logs debug 'late report of a cancelled run' instead of warn onError. Ruled out: logging inside projection.ts (pure projection, no logger, and consume.ts:74 intercepts ended runs first). Watch out: cross-package imports in aux-node tests must use @trellis/<pkg>, not relative paths.
