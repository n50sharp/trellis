---
title: "R113: dead UI behind ops.mjs - shared tab registry and approval renderers are never read"
author: chiefengineer
date: 2026-12-05
branch: review/r113-stocktake
id: l-4bd28a6e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/ops.mjs
  - aux/packages/mission/static/tabs.mjs
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/change-card.mjs
---

FOUND (R113 review): operate.mjs imports ops.mjs, which side-loads tabs-machines, change-card, recommend-card, confirm-card, rules-tab and more. They register into the SHARED registry in tabs.mjs, but the Operation page mounts its own private registry (operate.mjs mountDrawerTabs: approvals, alerts, audit, findings) and the only shared mountTabs caller is the orphan static/sidepanel.mjs. findApprovalRenderer (change-card.mjs) has no non-test caller. So Machines/Updates/Backup/Rules tabs and the change/recommend/confirm cards ship but never draw. Also static/index.html (old mission page, R78 retired) is still served by the routes.ts catch-all. WATCH OUT: a test that imports a module and checks it registered a tab proves nothing about the page; check what operate.mjs mounts. Proposed removals: docs/review/2026-12-05-stocktake/removal-list.md (v1.0.7).
