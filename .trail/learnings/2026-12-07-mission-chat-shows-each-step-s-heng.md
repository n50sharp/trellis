---
title: "Mission chat shows each step's actions, their outcomes and the step's result data"
author: Heng
date: 2026-12-07
branch: v1012-run
id: l-a5c080b2
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions_r145_self_steps.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/mission/src/chat/project.ts
  - aux/packages/mission/src/runner/index.ts
  - aux/packages/mission/src/runner/progress.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/types.ts
---

R148a (Cheng: 'I need to see the result in the chat'). Decided: the runner (mission/src/runner/run.ts #runMission io.step) posts one readable line per tool call of a planned step: 'Step n of m · <action> -> <outcome>' (progress.ts actionLine); the node's port (aux-node/src/wire_turns.ts missionAgentPort) names the action from tool_execution_start args (actionWords: clicked/typed/pressed/opened, app command with inputs) and the outcome from the tool_execution_end summary's first line (outcomeWords: ok / failed: why / nothing happened; a pane_snapshot is just 'ok'). #tryStep also posts the skill or app command with its inputs and what came of it (skillOutcome), and the agent's own answer as 'Step n of m · result: ...' (plainText strips fences, <untrusted> wrappers, JSON objects and 'Step done:' lines, max 400). chat/project.ts still drops raw 'step N:' traces (page dumps) and now strips untrusted wrappers and caps a progress line at 600. Watch out: a planned run no longer takes stepNow from the agent's 'Step N' words (the runner's own step counts); an old plan without steps_meta keeps the 'step N:' trace unless the port names the action ('Action n · ...'). Main-machine runs get the same lines through the R145 sender.
