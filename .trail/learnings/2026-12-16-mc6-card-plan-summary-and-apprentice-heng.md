---
title: "MC6: card plan summary and Apprentice-only sequence approval"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_3903df12
id: l-dd2d909c
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/plan_words.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/aux-node/src/overlord_plan.ts
  - aux/packages/mission/src/plan/fanout.ts
---

Decided: formatPlanDetail (aux/packages/mission/src/plan/plan_words.ts) renders 'Plan for <name> (N cards, in this order):', 'n. <machine> · <app> · <title>' (+ ' · waits for card k'), and '   Done when: <gates joined by ; >' whenever every row carries a card, leaving steps rows unchanged. PlanApprovalStep (aux/packages/mission/src/assist/approvals.ts) carries optional card and after fields. In aux/packages/aux-node/src/overlord_plan.ts, isCardsPlan checks rows[].card (not plan_style, per mc5 fallback handover) and needsPlanApproval returns true only for advisor (Apprentice) on cards plans and for all modes on steps plans; planAndPost, askPlanApproval, planRun, and handleRerunRequests start Operator/Supervisor cards missions at once while startMission (overlord_web.ts) gates only on askPlanApproval. Ruled out: intercepting missions.say in overlord_plan.ts to rewrite sayPlan's header, because missionStart tests in @trellis/mission call sayPlan directly and only fanout.ts knows whether version-gate fallback occurred. Watch out / NOT done: sayPlan in aux/packages/mission/src/plan/fanout.ts is outside owns: and still emits 'Running these steps:' instead of 'Running N cards:'; card is blocked until owns: includes aux/packages/mission/src/plan/fanout.ts.
