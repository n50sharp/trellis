---
title: A stuck mission step tries one other way before asking the owner
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_3f2146d9
cost: { minutes: 29, tokens: 170044 }
id: l-a76fa01f
scope: repo
status: active
src: agent
---

## Decided
D109b, runner/run.ts #runSteps + steps.ts. A once step that is not confirmed gets exactly one extra AGENT turn (skill and direct way not re-run), told what was tried, the page evidence, that try's last words and the advice since the step began (StepPort.advice plus words steered to the task, Run.heard). The owner's Retry gets the same. A later try whose last "Step done:" line says yes (saidDone) on a page showing the step's place (placeShown: majority of names/ids/positions, title and address lines ignored for words, no wrong ON/OFF, no far position) goes on as confirmed + doubt:true, evidence "with doubt: ...". After that a bare "Stop" ends the task.
Steps matching SENSITIVE_STEP_RE (save, send, delete, buy, upload) get neither: repeating could send or buy twice.
The extra try is NOT followed for learning (learnBegin skipped): it starts on a half-done page, so a skill saved from it would miss the first actions.
## Tried and ruled out
Parsing free prose for "success": too loose, hence the asked-for marker line; no marker means pause as before.
Requiring ALL names on the page for the doubt pass: then it never differs from confirmDoneWhen.
## Watch out
StepPort.advice has NO production wiring yet: aux-node (missions.ts / wire_learn.ts nodeStepPort) must supply the mission_recommendation lines. Those are appended on the overlord's ledger (mission/src/trust/correlate.ts, only in advisor mode), so a remote minion also needs them delivered. Until then only the failed try's own words and steered text reach the extra try.
Reuse: Hermes agent/tool_guardrails.py (bounded retries, "choose a different approach"); nothing fitting in the pi packages.
