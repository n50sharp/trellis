---
title: "Start button asks the chat's one plan approval"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_83e44478
cost: { minutes: 11, tokens: 80649 }
id: l-88fb8a82
scope: repo
status: active
src: agent
---

Decided: web startMission (aux-node/src/missions.ts, helper askPlanApproval) no longer starts a planned mission itself. It keeps the pending plan card for the current plan_revision, or posts one with chatApprovals.postPlan, and answers {state:planned, task_ids:[], awaiting_plan_approval:true}. Approve in chat runs the existing setPlanHandler -> missionStart(plan_approved:true), so the runner (mission/src/runner/run.ts hook, needsRunApproval) skips the per-machine ask. operate.mjs startSelectedMission shows 'waiting for your OK in Agent Chat' on that flag. Ruled out: Start passing plan_approved:true itself (the click would then skip the plan the owner never saw); adding the flag to StartMissionResult in mission/src/web/types.ts (not owned by this card, so the field is widened by a cast in missions.ts; add it to the type when that file is open). Watch out: with no chatApprovals wired (tests, headless) Start still starts directly as before; a Start on a draft is planned first by the UI (planDraft), whose planAndPost already posts the card, so Start reuses it and never doubles it.
