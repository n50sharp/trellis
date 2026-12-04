---
title: "Exploring sweep survives the agent's own stop"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_821e88e6
cost: { minutes: 1, tokens: 1611 }
id: l-de6b7ce4
scope: repo
status: active
replaces: l-b5625ad8
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/wire_learn_sweep.test.ts
---

Decided: Kheira (not the model) runs the feature sweep: createExploreChat (assist/explore_chat.ts) gives the agent the first half of the time, then calls ExploreSessionPort.sweep; wire_learn.ts explorePort.sweep saves the agent's own steps under the app name, then sweepFeatures + featureVisitor (learn/explore.ts) visit the FeatureList one skill per feature. Limits are 15/30 min everywhere (exploreLimitMs). Review fix 1: explorePrompt tells the agent to call app_learn stop, and that used to run endWatch, deleting the watch, so the sweep found no session and the closing falsely said every feature was covered. Now the handler's stop on a Kheira explore watch (w.kheira && w.explore) sets AgentWatch.wrapUp (and cuts the agent's steps under the skill name it gave, if any) and answers 'Kheira goes through the features now'; explorePort.status reports active:false so the chat stops prompting, and explorePort.finish ends and saves after the sweep. A sweep with no live session returns SweepResult.notRun and exploreClosing says it did not go through the features instead of 'nothing skipped'. Review fix 2: the feature list is fed by a wrapper on actor.driver.snapshot in hookActor (covers the agent's pane_snapshot, the before/after snapshots of an act and the page a navigate lands on; the pane controller's snapshot goes through the same driver) and by remember() in hookExtPane (add-on tab: agent snapshots and act answers). Ruled out: letting the agent save every feature itself (stopped after a few skills); sweeping while the agent still acts (two actors on one pane); ending the session on agent stop and re-opening it (a second approval card). Watch out: an agent-started (non-Kheira) explore still ends on stop and has no sweep; features only reachable after a click (dialogs) are skipped as 'could not find it again'; sidepanel.html still says '10 min cap' (not owned here); learn/index.ts does not export featureVisitor or skippedMessage, import from learn/explore.ts.
