---
title: "changes route mounted, flag true"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_e819663d
cost: { minutes: 1, tokens: 43399 }
id: l-ea4552ab
scope: repo
status: active
replaces: l-fb580fab
src: agent
touches:
  - schema/v1/aux-api.json
  - docs/changes.md
  - docs/setup.md
---

GET /mission/api/changes is now mounted in createMissionHandler (web/routes.ts) via the new MountMissionRoutesOptions.changes (ChangesDeps port); without it the route answers 503 E_UNAVAILABLE, other /mission/api/* still 404. changes/index.ts re-exports the real handleChanges from api.ts (stub dropped; createRollout is still a stub). schema/v1/aux-api.json implemented=true. docs/changes.md already says Approvals tab (change card from the chat approval message), no Changes tab. docs/setup.md names docs/windows-permanent.md as text until T153 lands. Watch out: nothing in the production wiring passes options.changes yet, so live it answers 503 until the overlord change_proposals store (T146) is handed to mountMissionRoutes. Supersedes l-fb580fab, l-8fdfc7bf and l-bde0463c.
