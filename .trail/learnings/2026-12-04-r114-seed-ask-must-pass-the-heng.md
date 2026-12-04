---
title: R114 seed ask must pass the chat gate
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_817f873c
cost: { minutes: 1, tokens: 43599 }
id: l-f3a43d81
scope: repo
status: active
src: agent
---

Decided: matchExplore (explore_chat.ts) is the one gate every live chat path asks (assist.ts, wire_ui_minion.ts x2, wire_ui_overlord.ts), and those files are not ours, so it now also answers true for a seed-list ask ({minutes:0, seed:true}) and createExploreChat uses the new internal matchExploreStart to tell a start from a seed ask. Ruled out: editing the four callers (not owned) and testing only createExploreChat directly (that hid the bug: matchSeedShow returned false whenever matchExplore was truthy, so the seed ask never left the gate). Watch out: never call matchExplore inside matchSeedShow (loops); a new caller that needs the minutes of a real explore start must use matchExploreStart or check seed.
