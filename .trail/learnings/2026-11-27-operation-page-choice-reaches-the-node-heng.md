---
title: Operation page choice reaches the node via the kanban fetch
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_88ec307b
cost: { minutes: 2, tokens: 42742 }
id: l-693026fa
scope: repo
status: active
src: agent
---

The Operation page (static/operate.mjs, not owned by this card) never POSTs /mission/api/selected; it only loads GET /mission/api/<id>/kanban when the picker changes. routes.ts now treats that kanban GET as the owner's selection (calls service.selection.select once per change), so bindBrowserTabMission in wire_services.ts follows the picker. select(null) now sets explicit=null (no mission) instead of undefined (fall back to latest), so 'no mission selected' survives the real binding; tested in aux-node panes.test.ts and browserext/selected_route.test.ts. Watch out: any other client fetching a board for mission X also selects X; a cleaner fix is a POST from selectMission() in operate.mjs.
