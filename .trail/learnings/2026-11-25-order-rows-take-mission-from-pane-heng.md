---
title: Order rows take mission from pane_action
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_f3e13c63
cost: { minutes: 2, tokens: 47336 }
id: l-190afb21
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/recommend.ts
  - aux/packages/mission/src/trust/orders.ts
---

Core approval_requested carries no mission_id/task_id, so orders.ts reads mission_id/task_id from the pane_action mark (addRow). recommend.ts keeps a module-level shared rec map so handleRecommendation({append,steer,now}) works without an injected service; steer only for source pane, plain 'The owner did: <text>'.
