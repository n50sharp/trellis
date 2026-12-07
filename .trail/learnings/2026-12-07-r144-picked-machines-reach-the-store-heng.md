---
title: "R144: picked machines reach the store; a machine answers to its short and host names"
author: Heng
date: 2026-12-07
branch: v1012-plan
id: l-29ea9278
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/web/routes.ts#parseCreateInput"
  - "aux/packages/mission/src/plan/turn.ts#machineNames"
  - "aux/packages/mission/src/plan/parse.ts#onlineMinions"
---

Root cause: web/routes.ts parseCreateInput and parseUpdateInput copied every setup field except machines, so store/api.ts cleanMachines never saw the R113m pin (missions.machines was [] on Ryzen for every mission). Decided: both parses copy machines (create only when non-empty; update also an empty list, which unpins); MissionFields carries machines. Machine matching goes through machineNames (plan/turn.ts): node id, name, aliases (onlineMinions now keeps every registry/host/info/host:<cap> name in MinionInfo.aliases) and each without the trellis-m- / trellis-overlord- prefix, lower case, short names under 3 letters dropped. isMachine (pinnedMinions/pinnedOffline) and namedOnlineMinions use it, so 'effibit01' and the Windows host name 'NGOM-RYZEN5800X' match; namedOnlineMinions never matches a node id in the text. The planning prompt adds 'also called <short>' per machine. Watch out: the pin after a repair turn holds because planMission runs applyNamedMachine (-> applyPinnedMachines) on whichever answer is used; keep that single exit path, and repairPrompt(…, ctx) repeats pinLines.
