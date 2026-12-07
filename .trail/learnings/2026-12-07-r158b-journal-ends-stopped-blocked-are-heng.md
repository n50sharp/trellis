---
title: "R158b journal ends: stopped/blocked are tries, a Retry that succeeds takes back its refusal"
author: Heng
date: 2026-12-07
branch: v1013-r158b
id: l-1302db67
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/plan_journal.ts
---

decided: TryOutcome gained stopped and blocked; the runner (run.ts #runSteps) sends step_try for them on their own chat line. stopped (owner Stop mid-step, mid-skill, or as the answer to the paused question) is an entry only in recordTry: no way counted, no words lesson, since the owner ended the step and judged no way. blocked (the pause timed out) is the refusal only when no refused try of the same mission/task/run/step was heard before it (the runner already sends refused with the question, so blocked after it adds an entry and no second count; double counting would make 'refused twice' sure from one question). A Stop before a pass tried anything (top of the loop) sends nothing. Retry: balanceRetry in plan_journal.ts takes back, once per refused entry (StepTry.taken_back), the failures that refused try counted (failedWays: the planned way, and the agent when it ran after a planned app way) when the same step then ends confirmed/doubt in the same mission/task/run with that SAME way as the one that did it; a failure of another way stays because it did fail. Ruled out: matching refusals across runs (a refusal in an earlier run then a success later is a real failure, existing 'm-2 refused, m-3 ok' test), and taking back the words lesson's refused count (the page really did not show the words then). watch out: the Skip take-back now goes through the same takeBack helper (removes a lesson left with nothing counted). Both paths (n-local selfProgress and a remote bus) end in PlanJournalStore.record, so both get this; an older minion that sends no stopped/blocked simply leaves no entry.
