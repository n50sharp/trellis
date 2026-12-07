---
title: "v1.0.12 input-fit: a command's number input comes from the learned argument's type, not its example"
author: Heng
date: 2026-12-07
branch: v1012-inputcheck
id: l-f3bbcf80
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_commands.test.ts
  - aux/packages/mission/src/plan/abilities.ts
  - aux/packages/mission/src/plan/input_fit.test.ts
  - aux/packages/mission/src/plan/parse.ts
  - aux/packages/mission/src/plan/review_t5778eaf0_repro.test.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided: AppCommand (plan/parse.ts) carries numbers?: string[], the top-level inputs whose learned tool argument was typeof number; wire_learn.ts skillCard fills it from step.args, abilities.ts commandField keeps it, inputShape (plan/turn.ts) says 'number' only for those (and never for identity names). Before, a digits-only example made a command's TEXT input a number (flight 'SQ321' refused for the argument learned as the text '321'), because the example is formatInputExample(value) and loses the type. Absent numbers (an older machine) means no number check, never a false refusal. Ruled out: a leading-zero rule on the example (a text '321' has none), and a type map for every input (only number matters to the check; objects already come from the dotted inputs). Watch out: an input the tool takes as a number but the exploring never sent (no learned argument) is not checked; nested numbers (filter.limit) are not top-level and not checked.
