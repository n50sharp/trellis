---
title: Planner asks each minion for its skills over the clean-up carrier
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_3193063f
cost: { minutes: 4, tokens: 99258 }
id: l-4ca605ac
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
---

Decided: the overlord's planner (missions.ts planDeps.appAbilities) gets another machine's learned skills through plan/skills_remote.ts: fleet.send terminal.run with command cleanup_op and cleanup_op {op:'skills', app}, answered by terminal.out cleanup_result.skills_card. Reason: wire_ui_minion.ts and wire_ui_overlord.ts already hand every cleanup_op / cleanup_result to missions.ts (cleanup_hook.ts), so no new fleet kind, subscription or file outside this card's owns. missions.ts wraps setCleanupMinion (isSkillsOp goes to createSkillsMinion, answering from nodeLearnSkillCard) and setCleanupOut (skillsRemote.onOut first, then the clean-up remote). ctx.minionSkills stays only as a test override. Ruled out: calling the minion's /mission/api/learn/skills HTTP route (the overlord has no address or login for a minion's page; the fleet channel is the only path between them) and a new fleet kind (the node tests count subscriptions). Watch out: the clean-up minion answers an unknown op with an error, so a skills op must be intercepted BEFORE cleanupMinion.handle; the skills ask times out at 3.5 s, under the planner's 4 s wait, and a machine that does not answer is left out of the prompt. Tests: plan/skills_remote.test.ts and the end-to-end case in aux-node/src/missions_abilities.test.ts (fails if the remote is not wired). The wait is MissionsContext.abilitiesTimeoutMs (default 3.5 s): a fake or silent minion that never answers delays planning by that long, so tests that plan with an online fake minion (r112c_plan_approval.test.ts) set it small. An older minion answers an unknown op with an error at once, so a mixed-version fleet does not wait.
