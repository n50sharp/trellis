---
title: D102 check-up test runs hand a stuck skill to the agent (D97 repair)
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_1ede1e87
cost: { minutes: 4, tokens: 15556 }
id: l-18131265
scope: repo
status: active
replaces: l-827b72f2
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_repair.test.ts
  - aux/packages/aux-node/src/wire_learn_repair_ext.test.ts
  - aux/packages/mission/src/learn/checkup.test.ts
  - aux/packages/mission/src/learn/checkup.ts
  - aux/packages/mission/src/learn/service.ts
---

DECIDED: LearnService.verify takes handOver:true (checkupSkills passes it): a test run that ends needs_agent on a skill with an end state calls armRepair like replay() does, so the agent's own finish of the goal repairs the skill through repairAct. Only the last stuck run on a pane stays armed (verify with handOver clears the pane's earlier hand-over first, because the recorder's baseline page is stale once a later skill ran). checkupSkills reports it as result.handOver and one 'I can mend ...' summary line; a skill merged away is dropped from the hand-over (stopRepair). wire_learn.ts runCheckup then calls hookRepair for each handOver pane (pane actor or add-on tab via wrapExtAct), the same hook runSkill uses. The starter skill is shipped as skills/starter/check-my-skills/SKILL.md, a byte copy of CHECKUP_SKILL_TEXT (tools/src/skill_checkup.ts); skill_checkup.test.ts fails when the two differ or the starter list lacks it. RULED OUT: arming inside checkupSkills itself (it only knows LearnService, the act wrap lives in wire_learn); a repair per failed skill (one pane, one page state, so one at a time). WATCH OUT: the check-up stays a single tool call, the repair happens in the agent's NEXT pane_act calls, so the summary must tell the agent to do the goal by hand. skills_home.test.ts caps the starter list at 15: the check-up skill is number 15, so the next starter skill needs that cap raised. Tests: wire_learn_repair.test.ts and wire_learn_repair_ext.test.ts (real browser_ext wiring; the fake tab needed a navigate answer for the check-up's fresh start).
