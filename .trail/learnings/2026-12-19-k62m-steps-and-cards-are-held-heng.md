---
title: "k62m: steps and cards are held to the agent's action record and outcome, not stopped per step for want of page proof"
author: Heng
date: 2026-12-19
branch: sf/trellis-harness/t_9db30eaf
cost: { minutes: 1, tokens: 2591 }
id: l-1c4b1114
scope: repo
status: active
src: agent
---

Decided: step_loop.ts notFullyChecked: a once step the page cannot confirm goes on marked 'not fully checked' (StepResult doubt:true, journal 'doubt', no extra try, no stop, no owner question in any mode) when the agent said 'Step done: yes', Tried.proven is empty (lenientVerdict failure, the node confirm port's no, a report step lacking its data), it is not a SENSITIVE_STEP_RE step, the step's span of the run's action record has an OK entry, and steps.ts unbackedClaims finds no claim without an OK action. Record: step_loop.ts actionRecordOf(run) (WeakMap per run, filled in watchedTurn from AgentStep summary/action/ok/outcome; one record per task, earlier steps count). Claims: steps.ts claimedActions = typed|clicked|picked|selected|set + a quoted, **bold** or Capitalised target; skipped inside quotes and after not/n't/will/to/is/was/already; typed needs an OK typed "x" overlapping the target, the others an OK click/pick/select/press/typing whose words name it; reads are never receipts. A fabrication sets Tried.proven/lied and the old path runs (extra try told why, then Supervisor stop or question). card_loop.ts judge: done reports are held to the same record (claimText = prose outside the card-report block + summary + reason): one rework naming each claim, then gate_unmet with 'you said you ...'. checkMatch: a boolean/list field is never looked for on the page (it returned unsure; the rework told the agent so and it turned app_loaded true into "LIVE": 205330-cards and 175748-cards, verified from Ryzen's ledger); a text value counts on any fresh line outside boxes (not clock lines), numbers still need a quoted line (k62j); quotedBox: a quoted '[eN] textbox "L" (value "V")' counts when the fresh read has that box, and V stands for a text or input the page shows nowhere outside a box.
Ruled out: holding receipts on page-confirmed or lenient-confirmed steps (non-owned tests r173/r179 have agent texts with claims and no io.step); requiring a non-read action (a step already done needs only a read).
NOT done (outside owns): D for cards. card/accept.ts gateMiss refuses any required gate whose met is not yes, so a card gate passed as 'unsure, not fully checked' would be returned and then blocked by the overlord; card_loop.ts therefore still reworks/blocks an unsure gate (unreadable page, only moving quotes, an input not tied, owner/judge gates; card_loop.test.ts:199 and :269 pin that). 191149-cards still stops on its planner-made input travel_mode=driving for that reason.
Watch out: a steps mission has no separate end-of-run check; its last (report) step's own check is the outcome check. 190730-steps set "Singapore" because the plan's step 2 said Singapore: it now goes on; the wrong place is the planner's.
