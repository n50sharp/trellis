---
title: "D108 approved exploring always explores: ready wait, panel path, state-in-name check"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_63ad1089
cost: { minutes: 18, tokens: 262926 }
id: l-9e1510c2
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_d108.test.ts
  - aux/packages/mission/src/learn/index.ts
  - aux/packages/mission/src/learn/objective.ts
  - aux/packages/mission/src/learn/coverage.test.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/learn/goal.ts
  - aux/packages/mission/src/learn/objective.test.ts
  - aux/packages/mission/src/learn/objective_d108.test.ts
  - aux/packages/mission/src/learn/objective_items.test.ts
---

Decided: (a) the agent's app_learn stop already only ended its own free-roam turn (wire_learn.ts agent handler sets wrapUp; explore_chat.ts runs the sweep after the loop), the real cause was the prompt: explorePrompt (assist/explore_chat.ts) told the agent to stop 'when you have mapped the app', so it answered 'already mapped in earlier sessions'. The prompt and skills/starter/explore-an-app/SKILL.md now say explore NOW even if explored before, never answer 'already mapped', and that stop ends only the agent's own looking. (b) exploreObjectives (learn/objective.ts) takes known: KnownSkill[] (wire_learn.ts sweep builds it from service.listWithData for the app: name, goal.objective, test.status, names of clicked controls); a seed ability or visible feature a WORKING skill covers is skipped and reported as alreadyCovered ('already covered by <skill>'); seed items are ordered by the last coverage report (new, failed, not reached, then covered). Only skills with a goal.objective are matched by their last pressed control, so the agent's own big untested skill never hides a feature. (c) press() and the item-card open() now go through pageReady (objective.ts, exported): looks until the controls (role, name, state) are the same in two looks readyGapMs (1000) apart, at most 15 s, a page showing no pressable control is never 'ready', and after one timeout later waits are capped at 3 s so a live clock page does not cost 15 s per press. wire_learn.ts passes readyGapMs 0 when settleMs is 0 (same pattern as paceMs) so old tests stay fast; the mission tests that call exploreObjectives pass readyGapMs: 0. (d) Panel path: Feature.path (explore.ts) = the presses that revealed a control from the page start. FeatureList.pressed(name,url) is called BEFORE the act (noteAct in the pane and add-on wrappers of wire_learn.ts, and again in press()); add() credits new controls to the pending press only when the look differs from the last look (the pre-click look inside the actor must not use it up) and only on the same address; loaded() clears it on navigate. fresh() in objective.ts navigates, drops, waits, replays the path through s.act (so the recorder puts those clicks at the start of the skill), then looks for the control. (e) State in the name: goal.ts switchBase; FeatureList keys 'Layer: OFF' and 'Layer: ON' as one feature; deriveCheck returns a switch check when a ': OFF'<->': ON' sibling flipped, and stateOf now also reads expanded/selected (PaneRef got both fields); press() does not press such a control back; featureSkillName gives 'Turn Weather on'. Languages (isLanguageOption: heading or known language names) are pressed once. Ruled out: a separate path store per app (the path belongs to the control and the visit); waiting only after the click (the card says before looking for the button, I also wait after replay steps). Watch out: service.saveSteps drops ObjectiveGoal.check when the steps already give a goal.end (a ': ON' switch), so the done-check of those skills lives in goal.end, not goal.check; the D73 'denied -> E_DENIED' test in wire_learn.test.ts (150 ms cap) is flaky on a loaded box, also on the base commit. No change to the item-list rule: list entries were already kept out of FeatureList by R119 (itemRefs).
