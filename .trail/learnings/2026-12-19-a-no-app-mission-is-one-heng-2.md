---
title: "A no-app mission is one chat-only answer step, planned in planAnswer (D28 updated)"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_3d074c01
cost: { minutes: 1, tokens: 1113 }
id: l-25577045
scope: repo
status: active
replaces: l-163b7d56
src: agent
---

Decided: a mission whose allowed_apps is empty (a plain question; M-A4-r1/r2 of k62a) goes to planAnswer in plan/turn.ts, not the steps prompt. planAnswerPrompt asks one planner turn for the machine only; the step is built in code: instruction = objective as written, app_origin '', done_when 'the answer is posted in the chat' (runner chatOnlyStep reads it as chat-only). An app step, several steps or junk from the model is replanned in code as that one step, never a draft. Cause (VERIFIED by a rebuilt prompt in turn.test.ts): the only app address in the prompt was pane_apps=[http://127.0.0.1:3000] on the Online minions line (missionBlockLines); the live pane_apps of M-A4-r1 is a GUESS (the mission record has no fleet status). missionBlockLines(ctx, answerOnly) drops pane_apps and abilities for this prompt. plan_failure.test.ts D28 'no apps and no address' was updated in the same branch: it now expects state planned with one step, app_origin ''. Ruled out: loosening parsePlanReply (must keep refusing an app outside the mission's apps when the mission has apps). Watch out: NOT verified that fanout/runner run an app_origin '' step end to end (fanout.ts uses app_origin ?? app_id ?? ''); the cards plan_style path still has the old no-app behaviour. VERIFIED: kheira-accept on Ryzen, mission 4285 pass 0 fail at 10e13c60.
