---
title: "A no-app mission is one chat-only answer step, planned in planAnswer"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_3d074c01
cost: { minutes: 24, tokens: 188778 }
id: l-163b7d56
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/plan/turn.test.ts
  - docs/v1.3.2/v132-design.md
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/plan/r161_short_plan.test.ts
  - aux/packages/mission/src/plan/turn_d109a.test.ts
  - aux/packages/mission/src/plan/parse.ts
---

Decided: a mission whose allowed_apps is empty (a plain question; M-A4-r1/r2 of k62a) goes to planAnswer in plan/turn.ts, not the steps prompt. planAnswerPrompt asks one planner turn for the machine only; the step is built in code: instruction = objective as written, app_origin "", done_when 'the answer is posted in the chat' (so runner chatOnlyStep reads it as chat-only). An app step, several steps or junk from the model is replanned in code as that one step, never a draft. Cause (VERIFIED by a rebuilt prompt in turn.test.ts): the only app address in the prompt was pane_apps=[http://127.0.0.1:3000] on the Online minions line (missionBlockLines), plus 'Plan style'/'Allowed apps: (none)' asked for app steps; the live pane_apps value of M-A4-r1 is a GUESS (no fleet status in the mission record). missionBlockLines(ctx, answerOnly) now drops pane_apps and abilities for this prompt. Ruled out: loosening parsePlanReply (it must keep refusing an app outside the mission's apps for missions that have apps). Watch out: old test plan_failure.test.ts D28 'no apps and no address -> draft' encodes the old behaviour and still fails; it is outside this card's owns and needs updating. Not verified: that fanout/runner run a step with app_origin "" end to end (fanout.ts uses app_origin ?? app_id ?? ""); the cards plan_style path still has the old no-app behaviour.
