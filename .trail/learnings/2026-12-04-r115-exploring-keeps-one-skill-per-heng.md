---
title: "R115 exploring keeps one skill per objective, only with a done-check"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_3d182f08
cost: { minutes: 8, tokens: 38313 }
id: l-b9a11b35
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_objective.test.ts
  - aux/packages/aux-node/src/wire_learn_sweep.test.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_chat_objective.test.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/objective.test.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/replay.ts
  - aux/packages/mission/src/learn/service.ts
---

Decided: exploring now works down the R114 seed list and then the visible features through mission/src/learn/objective.ts exploreObjectives (wired in wire_learn.ts explorePort.sweep; the old sweepFeatures/featureVisitor in explore.ts stay exported but the live sweep no longer uses them). Each objective gets a plain name (vagueTitle refuses 'Look around', one-word and bare panel names), is reached best way first (a read-only tool via surface.read when a session has one, else the control whose words overlap the seed item), and is kept only if deriveCheck finds a done-check from what the press changed: address key/route (keys named like camera/time are ignored) > switch state > a new label or text. A press that changes nothing the page can show is skipped as 'changed nothing I could confirm' and its steps are dropped (LearnService.drop) so they do not leak into the next skill. The check lives in LearnGoal.check (types.ts), is written as a 'Done when:' line (skillfile.ts goalLines), and replay.ts confirms it at the end of a run so outcomeOfReplay / the D96 test run calls a skill working only when the check showed. Same app + same objective (same words after dropping articles/plurals, or the same check) updates the old skill in LearnService.updateObjective (steps_version+1, old steps kept in references/steps-v<n>.json) instead of adding a copy. Every objective starts from a fresh load of the page its control was first seen on (navigate + drop), because the test run starts fresh too and an earlier press can leave a panel open. R114 review fix: the seed probe's in-page fetches carry header X-Kheira-Seed-Read (pane/src/driver/seed_probe.ts) and NetCapture.onRequest drops them before counting, so they never become data calls or op candidates. Ruled out: reading the seed before startWatch (it would read the app before the owner approved the session); a new DropReason (it would change every dropped-count assertion). Watch out: four old wire tests (wire_learn.test.ts exploringPane, wire_learn_d93, wire_learn_skilltest, wire_learn_sweep) had fake panes where a click changed nothing; they now show '<name> details' after a press, because a press with no visible change correctly saves no skill. Not done here: the data done-check is evaluated (evaluateCheck, replay readData option) but the live session has no read-only tool caller yet (doc 68 item 3), so data skills only appear when a surface supplies read. The explore-an-app SKILL.md lives at repo-root skills/starter/explore-an-app, outside this card's owns, so it was not touched.
