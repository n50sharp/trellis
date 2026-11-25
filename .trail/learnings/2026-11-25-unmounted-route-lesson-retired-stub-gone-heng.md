---
title: "Unmounted-route lesson retired: stub gone, flag true"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_e819663d
cost: { minutes: 1, tokens: 931 }
id: l-2c8e72eb
scope: repo
status: active
replaces: l-bde0463c
src: agent
touches:
  - schema/v1/aux-api.json
---

Replaces l-bde0463c: its claims (implemented=false, no GET /mission/api/changes branch in web/routes.ts, changes/index.ts exports the T135 stub) are false since t_e819663d. Now: route mounted in createMissionHandler, changes/index.ts re-exports the real handleChanges from api.ts, schema/v1/aux-api.json implemented=true. Watch out: production wiring does not yet pass options.changes, so live it answers 503 until the overlord change_proposals store is handed to mountMissionRoutes.
