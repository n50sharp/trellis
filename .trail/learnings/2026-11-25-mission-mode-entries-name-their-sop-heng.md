---
title: "mission.mode entries name their SOP for sop:<name>"
author: Heng
date: 2026-11-25
branch: main
id: l-00d509c8
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/modes.ts
  - aux/packages/aux-node/src/wire_trust_minion.ts
---

Decided: modes.ts tags every resolved allow entry with sop: <skill name> (tagged(), used by allow() for the task.assign body and by the mission.mode push sop_allow); wireTrustMinion groups entries by that name before sopMatch, so a hit is ruled 'sop:<name>' as tasks.md's mode_rule contract says. Before, the minion called sopMatch with one group named 'task' and every hit was 'sop:task'. Additive: schema/v1/fleet/payloads/mission.mode.json has no additionalProperties:false on entries, and untagged entries still fall back to 'task'. Ruled out: inferring the name from sop_names (the flat list loses which entries belong to which SOP).
