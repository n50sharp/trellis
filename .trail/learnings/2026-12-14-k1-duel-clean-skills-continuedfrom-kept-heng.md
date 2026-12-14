---
title: "K1 duel clean skills: continuedFrom kept and runHistory merge"
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_e0419aef
id: l-bf6d17e2
scope: repo
status: active
replaces: l-5e4180aa
src: agent
touches:
  - aux/packages/mission/src/learn/service.ts
  - aux/packages/mission/src/learn/skill_duel.ts
  - aux/packages/mission/src/learn/explore_skill.ts
---

Decided: in aux/packages/mission/src/learn/skill_duel.ts and service.ts LearnService.updateObjective, check isCleanSkill (test.status === 'working' and no failed/needs_agent run for current steps_version, matching v1 unversioned runs by skill_hash) before overwriting; combine LearnServiceDeps.runs with this.runHistory so unprojected same-process failures still taint a working skill even when deps.runs is wired. When clean, duel old and candidate 2x each via service.verify(..., {data, inputs}) so SKILL.md bytes and run records stay untouched on old wins/tie/unsafe/closed-pane/throw, and ignore recording events while dueling via LearnService.dueling. In explore_skill.ts, ItemTrail.kept marks kept skills so continuedFrom counts them into Continued.kept (excluding them from newSkills) for continuedLine. Ruled out: running un-dry verify on the old skill (rewrites Test run timestamps on SKILL.md). NOT DONE (outside owns): aux/packages/aux-node/src/wire_learn.ts still creates LearnService without deps.runs (skillRunsReader(db)), so cross-restart SQLite skill_runs history is not yet wired in production; aux/packages/aux-node/src/learn_explore_port.ts, mission/src/learn/objective_nav.ts, objective.ts, and assist/explore_chat.ts still do not forward LearnService.cut().kept/summary into run.kept, ItemTrail.kept, or exploreClosing (kept skills still report as updated).
