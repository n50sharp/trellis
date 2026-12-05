---
title: "R113b: approvals live only in Agent Chat, old tabs and cards removed"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_bc082bba
cost: { minutes: 16, tokens: 194562 }
id: l-d985b6f7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_tail_overlord.ts
  - aux/packages/mission/src/changes/index.ts
  - aux/packages/mission/src/index.ts
---

Decided: removed the Approvals tab, its badge (#approvals-badge, #menu-approvals-badge, refreshApprovalsBadge in static/operate.mjs), GET /mission/api/approvals (src/ops/approvals.ts), GET /mission/api/changes (src/changes/api.ts), the recommendation done/dismiss route in src/web/routes.ts, the old Machines/Updates/Backup tab files, the change/recommend/order cards, the dead side-panel shell and the 503 backup stub in aux-node/src/wire_tail_overlord.ts. The drawer button now says 'Plan & alerts' and has Alerts, Audit, Findings. static/counts.mjs lost its approvals count too: it was the top-bar summary ('N pending approvals') and fetched /approvals every 3 s; with the route gone it would sit at 0 and mislead, so computeCounts/fetchAnswers/writeBadges/renderSummary no longer know approvals. static/tabs-builtin.mjs lost its unused machines/approvals placeholder tabs. Kept on purpose: src/updates/api.ts and src/backup/api.ts (core/e2e/e2e009/fleet_tail_test.go and aux-node/src/tail_wiring.test.ts call POST /mission/api/updates/rollout and /backup/run, so they are live HTTP, only their cards were dead), changes/rollout.ts, trust/recommend.ts (handleRecommendation stays exported, TrustService.recommendations type kept because wire_trust_overlord.ts still sets it), rules-tab (R113c). Ruled out: editing schema/v1/aux-api.json and wire_trust_overlord.ts (outside this card's owns). Watch out: schema/v1/aux-api.json still lists GET /mission/api/approvals, GET /mission/api/changes and the recommendations done/dismiss route as implemented; a later card should mark them removed. Test that a pending approval shows in Agent Chat and nowhere else: static/approvals-in-chat.test.mjs (bridge src/ui/approvals-in-chat.static.test.ts) plus the drawer test in static/operate.test.mjs.
