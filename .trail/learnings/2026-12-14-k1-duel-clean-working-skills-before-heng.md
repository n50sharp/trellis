---
title: K1 duel clean working skills before replacing
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_e0419aef
id: l-5e4180aa
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/service.test.ts
  - aux/packages/mission/src/learn/skill_duel.ts
---

Decided: in aux/packages/mission/src/learn/skill_duel.ts and service.ts LearnService.updateObjective, check isCleanSkill (test.status === 'working' and no failed/needs_agent run for current steps_version, matching v1 unversioned runs by skill_hash) before overwriting; when clean, duel old and candidate 2x each via service.verify(..., {data, inputs}) so SKILL.md bytes and run records stay untouched on old wins/tie/unsafe/closed-pane/throw, and ignore recording events while dueling via LearnService.dueling so duel replays do not leak into the next cut. Kept updated: true alongside kept: true and summary in LearnService.cut so existing objective.test.ts / objective_nav.ts callers do not misclassify a kept skill as newly saved. Ruled out: running un-dry verify on the old skill (would rewrite Test run: timestamps on SKILL.md and break byte-identical keeps). Watch out: learn_explore_port.ts, objective.ts, and explore_chat.ts are outside owns:, so LearnService.cut returns kept/summary and explore_skill.ts continuedLine supports Continued.kept, while forwarding kept from learn_explore_port.ts into exploreClosing is left un-wired.
