---
title: Exploring sweeps the feature list at runtime; 15/30 minutes everywhere
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_821e88e6
cost: { minutes: 11, tokens: 174379 }
id: l-b5625ad8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/learn/explore.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_learn_d78.test.ts
---

Decided: Kheira (not the model) runs the feature sweep. createExploreChat (assist/explore_chat.ts) gives the agent the first half of the session (agentUntil, also what the exploreMark tells the runtime), then calls the new optional ExploreSessionPort.sweep with the time left; wire_learn.ts explorePort.sweep first saves the agent's own steps under the app name (service.cut), then runs sweepFeatures over the session's FeatureList with featureVisitor (learn/explore.ts). The list is fed by hookActor / hookExtPane (every snapshot they take) plus the sweep's own looks. A visit finds the feature by name on the page (else navigates to the page it was first seen on), clicks by text through the guarded+recorded act, adds the new screen's features, presses switches/checkboxes twice (on and off), cuts one skill (Use X / Turn X on and off / Open the X tab). exploreClosing lists saved and skipped (skippedMessage). Limits: EXPLORE_CHAT_DEFAULT/MAX_MINUTES now derive from EXPLORE_DEFAULT_MS/MAX_MS (15/30); startWatchOnce always uses exploreLimitMs(hint.minutes); the side-panel Watch/Learn cap and the ApiLearnService cap use EXPLORE_DEFAULT_MS. Ruled out: letting the agent save every feature itself (that was the old, prompt-only rule and it stopped after a few skills); sweeping at the same time as the agent (two actors clicking one pane). Watch out: only the agent's half is time-capped, a port without sweep keeps the old all-the-time behaviour; features only reachable after a click (dialogs) are skipped with 'I could not find it again' when the page is reloaded to its first-seen address; browser-ext/static/sidepanel.html still shows the text '10 min cap' (not owned by this card); mission/src/learn/index.ts does not export featureVisitor or skippedMessage, so import them from learn/explore.ts.
