---
title: K10 offline text-named machine
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_efc99506
id: l-d6196319
scope: repo
status: active
replaces: l-1f23931f
src: agent
touches:
  - aux/packages/mission/src/plan/plan_pinned.test.ts
  - aux/packages/mission/src/plan/turn.ts
---

Decided: extracted namedMinionsIn from namedOnlineMinions in aux/packages/mission/src/plan/turn.ts and added namedOfflineMinions (reading n.name, n.host, health info.name/info.host, and host: capabilities like onlineMinions) so planMission fails with named_offline ('<machine> is offline; nothing was planned onto another machine') when objective/sub-objectives name an offline fleet node and no online machine is named or picked. Ruled out: reusing pinned_offline (tells the owner they picked it in setup) or changing ctx.minions to include offline nodes. Watch out: fleet.status nodes rows are registry.Node with host, not name.
