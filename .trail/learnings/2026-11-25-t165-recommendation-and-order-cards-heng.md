---
title: T165 recommendation and order cards
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_38f139c3
id: l-35b5d48d
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/confirm-card.mjs
  - aux/packages/mission/static/recommend-card.mjs
---

recommend-card.mjs and confirm-card.mjs use textContent-only DOM construction and trust-cards.css with ember.css tokens because innerHTML is forbidden and ember.css owns the page background. Registered a predicate (msg.type === 'recommendation') and 'order:' prefix on registerApprovalRenderer from change-card.mjs because ops.mjs imports both modules and chat messages dispatch through the registry. Confirm all posts sequentially to /canvas/approvals/<id> with {decision: 'approve', node} for pending non-expired rows only so expired rows never trigger approval requests.
