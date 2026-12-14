---
title: "K1 skill duel: end-to-end kept summary and node.db skill_runs wiring"
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_e0419aef
id: l-263b5a08
scope: repo
status: active
replaces: l-bf6d17e2
src: agent
touches:
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/skill_duel.ts
  - aux/packages/mission/src/learn/objective_nav.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/explore_skill.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/learn_explore_port.ts
---

Decided: in aux/packages/mission/src/learn/skill_duel.ts (isCleanSkill, judgeDuel, runSkillDuel, skillRunsReader) and service.ts (LearnService.updateObjective), clean working skills (test.status === 'working' and no failed/needs_agent run on current steps_version across LearnServiceDeps.runs + this.runHistory) duel old vs candidate 2x via dry service.verify(..., {data, inputs}) while LearnService.dueling ignores hookActor events. When old wins, updateObjective returns updated: false, kept: true, summary so LearnService.cut omits updated; learn_explore_port.ts forwards kept/summary without adding untouched kept skills to w.kept and tracks duelVerified so explorePort.verify skips a 3rd verify for duel winners. objective_nav.ts (save, newRun) and objective.ts (finish, keptMessage, objectiveMessage) record kept/keptSummary and tag matching covered ItemTrail entries with kept: true so explore_skill.ts continuedFrom/continuedLine and explore_chat.ts exploreClosing/mergeSweeps report kept skills in plain words instead of 'I updated'. In aux/packages/aux-node/src/wire_learn.ts, createLearnWiring passes runs: nodeSkillRuns(stateDir) using skillRunsReader against node.db skill_runs (with existsSync check and busy_timeout) so failed runs survive node restarts. Ruled out: keeping updated: true on kept skills (misclassified kept skills as updated in objective_nav) and keeping a persistent read-only SQLite handle in wire_learn without knowing when node.db is rebuilt. Watch out: judgeDuel uses a 10% median ms improvement rule, so unit tests with fast in-memory panes must pass a deterministic now clock (as in objective.test.ts setup and service.test.ts) to avoid 0ms vs 1ms wall-clock jitter.
