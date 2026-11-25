---
title: T156 mode store
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_b2531744
cost: { minutes: 7, tokens: 114444 }
id: l-06e67aa5
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/modes.ts
  - aux/packages/mission/src/trust/api.ts
  - aux/packages/mission/src/store/projection.ts
  - aux/packages/mission/src/store/store.ts
  - aux/packages/mission/src/store/api.ts
  - aux/packages/mission/src/plan/fanout.ts
---

mission_mode_set is projected into missions.mode/sops_json/mode_by/mode_at (mission scope) and mission_modes (minion override; to null deletes). Modes.set uses Missions.record (check, append, apply) so the projection is current before push; push goes only to minions holding no override on a mission-scope change. Missions.modeInit (set by T164 to modes.init) appends the from-null mode event right after mission_created. Old fleet.db files get the new missions columns via ALTER in MissionStore ctor. Watch out: handleMode returns boolean (routes.ts ignores it). Rig skill dir is /var/lib/trellis/agents/overlord/skills (agentHome/skills).
