---
title: R112c plan approval in chat and R112a step fields in store
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_98bb200e
id: l-d3cd108e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/fanout.ts
---

DECIDED: store.ts (mission_tasks.spec_json with ALTER TABLE migration in migrateMissions), projection.ts stepRow(), plan/fanout.ts, and web/types.ts preserve R112a step fields (goal, done_when, kind, every_s, for_min, way_hint). assist/approvals.ts adds postPlan/formatPlanSummary/setPlanHandler and kind:'plan' with Approve/Change/Cancel; assist-panel.mjs renders Approve/Change (inline form)/Cancel and routes plan: directly to /assist/approval. aux-node/src/missions.ts planAndPost posts the plan after planMission and wires Approve (missionStart with plan_approved:true), Change (missions.update + re-plan), and Cancel (missions.archive, since planned cannot transition to failed in store/states.ts). runner/run.ts taskNeedsStepApproval skips #askOwner when plan_approved is true unless a step saves/sends/deletes/buys/uploads. RULED OUT: adding steps_meta unconditionally to every task body (broke strict body equality in plan.test.ts). WATCH OUT: planned->failed is illegal in MISSION_TRANSITIONS, so Cancel archives the planned mission.
