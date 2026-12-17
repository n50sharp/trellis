---
title: Web create keeps plan_style and mode
author: Heng
date: 2026-12-17
branch: sf/trellis-harness/t_7e558f70
cost: { minutes: 21, tokens: 145200 }
id: l-7f9298c3
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/overlord_web.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/src/web/types.ts
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/mission/src/web/mission_update.test.ts
  - aux/packages/mission/src/web/routes.test.ts
  - docs/v1.3.2/v132-design.md
  - aux/packages/mission/src/store/api.ts
  - aux/packages/aux-node/src/wire_trust_overlord.ts
  - aux/packages/mission/src/trust/modes.ts
---

Decided: parseCreateInput and parseUpdateInput (aux/packages/mission/src/web/routes.ts) copy plan_style from fields or the top level; create also takes a top-level mode, refused with 401 without Trellis-Login, the same guard as POST /mission/api/<id>/mode (trust/api.ts handleMode), otherwise create would be a way around that check.
Passing mode to Missions.create is not enough by itself: Missions.modeInit (mission/src/store/api.ts) was assigned only in trust/modes.test.ts, so production wrote no mission_mode_set. createOverlordWeb (aux-node/src/overlord_web.ts) assigns it and calls modes.init only when a mode was named, so creates without a mode (and their sops) still record no event. Ruled out: assigning modes.init unconditionally, which would pin the configured default_mode onto every new mission.
Watch out: a new key in the store's FIELD_KEYS must be copied by parseCreateInput; the gate is the test 'gate f16' in web/routes.test.ts, which reads the FIELD_KEYS literal out of store/api.ts. The gate covers create only: parseUpdateInput still does not copy area_asset (not changed here). A cards mission whose effective mode is not advisor needs no plan approval (overlord_plan.ts needsPlanApproval), so plan_style cards from the web can now lead to a run without a plan card.
