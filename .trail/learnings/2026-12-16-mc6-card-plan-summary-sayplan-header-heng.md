---
title: "MC6: card plan summary, sayPlan header, and Apprentice-only sequence approval"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_3903df12
id: l-56ac6ad0
scope: repo
status: active
replaces: l-dd2d909c
src: agent
touches:
  - aux/packages/mission/src/plan/plan_words.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/aux-node/src/overlord_plan.ts
  - aux/packages/aux-node/src/overlord_web.ts
---

Decided: formatPlanDetail (aux/packages/mission/src/plan/plan_words.ts) renders 'Plan for <name> (N cards, in this order):', 'n. <machine> · <app> · <title>' (+ ' · waits for card k'), and '   Done when: <gates joined by ; >' when every row carries a card, leaving steps rows unchanged. sayPlan (aux/packages/mission/src/plan/fanout.ts) checks rows.every(r => Boolean(r.card)) on ordered rows (already stripped by cardAsStep on version-gate fallback) and emits 'Running N cards:' (or 'Running 1 card:') for cards plans and 'Running these steps:' for steps plans. PlanApprovalStep (aux/packages/mission/src/assist/approvals.ts) carries optional card and after fields. In aux/packages/aux-node/src/overlord_plan.ts, isCardsPlan checks rows[].card and needsPlanApproval returns true only for advisor (Apprentice) on cards plans and for all modes on steps plans; planAndPost, askPlanApproval, planRun, and handleRerunRequests start Operator/Supervisor cards missions at once while startMission (overlord_web.ts) gates only on askPlanApproval. Ruled out: intercepting missions.say in overlord_plan.ts to rewrite sayPlan's header, because missionStart tests call sayPlan directly and only fanout.ts knows whether version-gate fallback occurred. Watch out: cardsRefusal strips card/after via cardAsStep before sayPlan runs, so sayPlan and formatPlanDetail both stay in sync by keying off rows[].card rather than mission.plan_style.
