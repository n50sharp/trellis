---
title: "No-app mission: parsed plan becomes one answer step, junk still retries once"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_3d074c01
cost: { minutes: 19, tokens: 65035 }
id: l-4b2f516a
scope: repo
status: active
replaces: l-25577045
src: agent
touches:
  - aux/packages/mission/src/plan/turn.test.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided: planAnswer (plan/turn.ts, called from planMission for allowed_apps empty) asks the planner with answerPlanningPrompt (no pane_apps, no abilities via missionBlockLines answerOnly). If the answer parses as JSON (planJson), whatever its steps are (an app step, several steps) is replaced in code by ONE chat-only step: instruction = objective, app_origin '', done_when 'the answer is posted in the chat'. If the answer is NOT JSON it is not a plan: ONE stricter retry (answerRepairPrompt, same one-step shape, no app) and then fail 'plan_invalid: invalid JSON: ...', posted once as 'I could not plan this mission: invalid JSON: no JSON object in the answer.' This is what aux-node missions.test.ts D32 pins (2 planning turns); the first version of planAnswer turned junk into an answer step after 1 turn and broke D32 on the merge check. Cause of the original draft (VERIFIED by a rebuilt prompt in turn.test.ts): the only app address in the prompt was pane_apps=[http://127.0.0.1:3000] on the Online minions line; the live pane_apps of M-A4-r1 is a GUESS. Ruled out: loosening parsePlanReply (a mission with apps must still refuse an app outside them). Watch out: NOT verified that fanout/runner run an app_origin '' step end to end; the cards plan_style path keeps the old no-app behaviour; plan_failure.test.ts D28 now expects planned with one step. VERIFIED: Ryzen mission 4287 pass 0 fail, aux-node 1192 pass 0 fail (one earlier run had a flaky panes.test.ts live.lease failure, same sha green on rerun).
