---
title: changes api flag stays false until route is mounted
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_ae246bb3
cost: { minutes: 1, tokens: 1342 }
id: l-bde0463c
scope: repo
status: active
src: agent
touches:
  - schema/v1/aux-api.json
  - aux/packages/mission/src/web/routes.ts
  - docs/setup.md
---

GET /mission/api/changes implemented=false in schema/v1/aux-api.json: aux/packages/mission/src/web/routes.ts (outside T154 owns) has no branch for it and changes/index.ts still exports the T135 stub handleChanges; flip to true once a card mounts changes/api.ts. Change card lives in the Approvals tab (static/change-card.mjs), not a Changes tab. docs/windows-permanent.md (T153) is referenced as text in docs/setup.md until it exists.
