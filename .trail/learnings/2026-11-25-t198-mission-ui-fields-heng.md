---
title: T198 mission ui fields
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_0ca6205a
cost: { minutes: 3, tokens: 65281 }
id: l-b6363437
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/store/api.ts
---

sub_objectives and roles are new missions columns (ALTER-migrated in MissionStore ctor) set from mission_created; systems never reach the ledger: Missions.create maps them via systemsToApps (store/ui_fields.ts) into apps. The plan seed is only the planningPrompt blocks (plan/turn.ts); parsePlanReply and mission_planned unchanged.
