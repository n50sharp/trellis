---
title: "v1.0.12 review fixes: object inputs kept as JSON text, number type only for commands, one reading of escaped JSON"
author: Heng
date: 2026-12-07
branch: v1012-inputcheck
id: l-351116a7
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/command_step.test.ts
  - aux/packages/mission/src/plan/command_step.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided (ChiefEngineer review of the input-fit check): (1) commandOf (plan/command_step.ts) and the non-command branch of parseStepExtras (plan/turn.ts) keep a plain-object input value as JSON.stringify(v) instead of dropping it / refusing 'inputs must be text values'; the planner card says 'area as one JSON object', which a model writes as a raw object, and the drop made planQuality say 'leaves inputs empty' and sent the runner to the LEARNED area (the wrong place). Arrays and null are still not text values. (2) inputShape (turn.ts) infers 'number' only when the skill has a command (the tool's learned argument was a number) and the example has no leading zero: a skill learned by watching has whatever the owner typed as its example ('321' for flight SQ321), so a number there refused ordinary text. Ruled out: widening IDENTITY_INPUT by names (flight, postcode, phone... never ends). (3) objectText (command_step.ts) is the one reading of 'JSON text, also with escaped quotes'; coerce (what the runner sends) and inputMisfit (what the plan check accepts) both use it. Watch out: any new place that accepts a plan input as an object must go through objectText, or the check and the runner disagree and the step fails at run time.
