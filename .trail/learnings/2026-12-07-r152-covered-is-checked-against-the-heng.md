---
title: "R152: 'covered' is checked against the skills saved now; delete all forgets covered items"
author: Heng
date: 2026-12-07
branch: v1012-r152
id: l-f9cc16ea
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/explore_skill.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/service.ts
---

Decided: ExplorePlan.#decide (mission/src/learn/explore_skill.ts, case covered) used to skip an item whenever the journal said covered unless its skill was KNOWN not_working; a skill that no longer exists gave status undefined and still skipped, so after delete all exploring listed 'Already covered by a working skill ... (by an earlier run)' for skills that were gone and never relearned them. Now, once ctx.known is given, covered counts only if the entry's skill is saved and status working (coveringStatus, app prefix before a colon ignored); gone, untested, not_working, or an entry naming no skill => try (reopened reason), and the pass's working() still finds a real working skill by objective/controls. exploreObjectives copies o.known into plan.ctx.known when the plan was built without it. Delete all (LearnService.deleteAll -> deps.afterDeleteAll with the apps whose skills were really archived) lets wire_learn forgetCoveredBy drop covered items of each app's explore-<app> journal (forgetCovered; method, failed and left-alone items stay; found by origin in the skill so a renamed app is found) and the covered rows of the seed coverage report. Ruled out: archiving explore-<app> with the learned skills (it is not learned:true, holds the method), clearing only at delete time (a minion's skills are removed by the realm sync with no deleteAll call there, so the use-time check is what holds on every node). Watch out: the explore-skill journal 'skill' name must stay equal to the saved skill's data.name (itemKey) or the plan reopens a still-working item; the pass then re-finds it via working(), so the cost is one look, not a duplicate skill.
