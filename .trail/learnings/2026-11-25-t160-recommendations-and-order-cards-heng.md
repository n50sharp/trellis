---
title: T160 recommendations and order cards
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_f3e13c63
cost: { minutes: 4, tokens: 72760 }
id: l-538d4000
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/chat/project.ts
  - aux/packages/mission/src/trust/index.ts
---

recommend.ts createRecommendations keeps a rec_id map fed by project() (the TrustProjector) so decide() knows task and text; done steers 'The owner did: <text>' only with a task_id. orders.ts createOrderGrouping.project patches out.push per projection (WeakMap on out) to drop the per-request approval messages of grouped rows, since projectChat pushes them after the hook. createOrderGrouping now lives only in orders.ts (removed from recommend.ts to avoid a duplicate export). Chat message type 'recommendation' and card rows are cast, MsgType is not widened (project.ts not owned).
