---
title: "R114 feature list is an app_learn tool action, not chat words"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_817f873c
cost: { minutes: 25, tokens: 66096 }
id: l-cab39fb0
scope: repo
status: active
replaces: l-f3a43d81
src: agent
touches:
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/mission/src/assist/explore_chat_seed.test.ts
  - aux/packages/tools/src/app_learn.ts
---

Decided: the owner sees the seed list because the AGENT calls app_learn action seed_list (tools/src/app_learn.ts) on any chat path; the tool sends the wl1: hint {seed_list:true, app} (same trick as checkup, so pane-host.ts and the core need no change) and wire_learn.ts handlerRun answers from seedAnswer (in-memory lists, then learn-seeds store, pickSeed by app name/host). seedPromptLine tells the agent to use it. Ruled out: the chat regex route (matchSeedShow / SEED_ASKS in explore_chat.ts, and widening matchExplore so the gate let it through): every live path (assist.ts, wire_ui_minion.ts x2, wire_ui_overlord.ts) gates on matchExplore truthiness and those files are not ours, and Kheira's design rule is that the agent works through a tool, not chat regex. matchExplore is back to explore starts only; ExploreSessionPort.seedList stays as the same lookup (tested in wire_learn_seed.test.ts). Watch out: a test that calls createExploreChat directly hid the unreachable branch before; wire_learn_seed_tool.test.ts runs gate -> real tool registry -> real node handler, keep it that way. seed_list reads nothing new and needs no approval or pane.
