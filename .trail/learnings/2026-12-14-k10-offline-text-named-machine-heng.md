---
title: K10 offline text-named machine
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_efc99506
id: l-1f23931f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/plan_pinned.test.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided: extracted namedMinionsIn from namedOnlineMinions in aux/packages/mission/src/plan/turn.ts and added namedOfflineMinions so planMission fails with pinned_offline when objective/sub-objectives name an offline fleet node and no online machine is named or picked. Ruled out: changing ctx.minions to include offline nodes (would break planningPrompt and applyNamedMachine). Watch out: namedOfflineMinions relies on deps.fleetStatus() returning nodes.
