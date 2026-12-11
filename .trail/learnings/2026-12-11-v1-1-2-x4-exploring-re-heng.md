---
title: "v1.1.2 X4: exploring re-checks saved working skills and counts them as tries"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_b0bda4f8
cost: { minutes: 21, tokens: 300014 }
id: l-9f9abaae
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn_recheck_x4.test.ts
  - aux/packages/mission/src/assist/explore_chat_tries_x4.test.ts
  - aux/packages/mission/src/learn/explore_covered_r152.test.ts
  - aux/packages/mission/src/learn/explore_recheck_x4.test.ts
  - aux/packages/mission/src/learn/explore_skill.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/wire_learn_trylog_x5.test.ts
  - aux/packages/aux-node/src/wire_learn_d108j.test.ts
---

Decided: ExplorePlan.#decide (mission/src/learn/explore_skill.ts, case covered) now returns action 'recheck' (priority 2, recheck = the journal's skill name) when ctx.known says the covering skill is working; without ctx.known it still skips covered. exploreObjectives (objective.ts) presses nothing for it, still lists it in alreadyCovered (old messages and wire_learn_d108j keep working) and returns it in the new ObjectiveResult.rechecks; with a plan, has1/has2 hits (a working skill found by objective/control) are re-checks too. wire_learn.ts keeps rechecks, skill ids (by itemKey of data.name) and the keeper on ExploreRun during sweep; the new port method recheck(session, limitMs) runs each skill's own saved test exactly like the D96 verify loop (inPaneTurn + keeper.putBack around service.verify, unsafeReason first: never re-run, one test per skill id), logs one X5 'explore try' line (way recheck) per re-check that ran, and review() merges results with mergeRechecks before saveRun. explore_chat.ts calls recheck after verify (verify only runs when something new was saved) with until-now(), then exploreClosing adds triesLine after continuedLine and drops re-checked names from the 'left alone' line. Journal: way 'recheck' attempts (Way union, never in DEFAULT_WAYS or the method); a passed re-check replaces the previous passed one (so ATTEMPTS_KEPT keeps the real ways); a failed one sets last failed, test_failed on the recheck attempt and on the covered attempts, so planWays reopens those ways. A re-check that did not run (time up, unsafe) leaves the journal untouched: ItemTrail.recheck marker only. Ruled out: checkupSkills (learn/checkup.ts) - it hands a failing goal to the agent (model call) and re-tests every skill of the app; recording a not-reached re-check as not_reached in the journal (next run would re-explore a covered item from scratch). Watch out: verify() deletes keptState for the session, so the re-checks use ExploreRun.keeper captured at sweep time; triesOf counts one try per item (earlier attempts are not extra tries); the harness A16 rule is a separate card.
