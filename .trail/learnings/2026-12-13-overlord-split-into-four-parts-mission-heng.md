---
title: "Overlord split into four parts, mission package names its port types"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_3e764428
cost: { minutes: 1, tokens: 3471 }
id: l-b97a15cc
scope: repo
status: active
src: agent
---

## Decided
startOverlord (aux-node/src/missions.ts) was one 1,650-line closure with 62 never-casts. It is now a ~250-line assembler over four parts built in order: overlord_plan.ts createOverlordPlan (self id, machine names, runs, planner journal, planDeps, plan card, rerun requests) and createOverlordGaps (capability gap, changes, rollout); overlord_judge.ts createOverlordJudge (blockInfo/blockFor, taskCanceller, stopRunningMission/stopMission/stopIfOpen, step results, end reports, alerts and notifications, heartbeats and degradedTick); overlord_chat.ts createMissionScan, chatTasksOf, createOverlordChat (OwnerWordsChat, ownerConfirm, missionAct, talk helpers); overlord_web.ts createOverlordWeb, createStepTabs, bindOverlordCleanup, webErr. Each part owns its own state and reads the ledger through its own hook: applyEvent calls judging.noteBlock, plan.apply, consumer.apply, projection.apply, judging.apply, gaps.apply (own events only), chat.apply, judging.settle in that order (the old order). Later parts reach earlier ones directly; the few backward links (judge -> chat for reports, judge -> unwireTrust.missionEnded, scan -> chat.missionOf, local runner -> judging.recordStepResults) are arrows over consts declared later in startOverlord, only called after it returns.
Most casts hid nothing: with them removed tsc reported 14 mismatches. The real drift is web/types.ts MissionRecord (objective string, time_window without null) vs store Mission (both nullable), web MissionFields vs store MissionFields (time_window null), web PlanStep vs plan PlanStep (app_origin optional vs required). Each is one named assertion in overlord_web.ts (record, recorded, storeInput, the editPlan steps). mission/src/index.ts now exports the port types (PlanTurnDeps, FanoutDeps, GapDeps, RolloutDeps, MissionChatOptions, NotificationRow, TaskSteer, MissionRecord, MissionWebService, WebPlanStep, LedgerEventLike, ...).
Deleted, not moved: the duplicate plan card (postPlanCard), the cleanup selfNode (uses plan.getSelfId), the duplicate blob.put (putBlob), the try/catch webErr in every web method (guarded), the human:/login helpers (humanActor, loginOf), the 'stopped' state check (not a MissionState), onLocalStepResults/selfIdCache late-binding variables.
## Tried and ruled out
Moving the store/web type fix into mission/src/web/types.ts or store/store.ts: not owned by the card. Changing MissionLedgerEvent.node_id to required: tests build events without it; feedTail asserts LedgerEventLike instead.
## Watch out
The overlord_* files import from missions.ts and missions.ts imports them (an ESM cycle). It is safe only because no part uses a missions.ts binding at module top level; keep cross-file exports as functions or plain consts read at call time. Three tsc errors remain in missions.ts (wireTrustOverlord/wireTailOverlord/wireUiOverlord append types want events without sensitivity); they were there before and live in unowned wire_* types. Better fix later: make web/types.ts MissionRecord.objective string | null, then record/recorded go.
