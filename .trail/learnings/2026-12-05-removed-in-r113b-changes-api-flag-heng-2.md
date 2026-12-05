---
title: "Removed in R113b: changes api flag stays false until route is mounted"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_bc082bba
cost: { minutes: 11, tokens: 14869 }
id: l-7021c427
scope: repo
status: active
replaces: l-bde0463c
src: agent
touches:
  - aux/packages/mission/src/ops/index.test.ts
  - aux/packages/mission/static/operate.test.mjs
---

Ruled out / gone (R113b, Kheira v1.0.7, owner's R113 removal list): the code this learning describes (mission/static change-card.mjs, recommend-card.mjs, confirm-card.mjs, tabs-machines.mjs, backup-card.mjs, tabs-approvals.mjs, mission/src/changes/api.ts) was deleted; approvals live only in Agent Chat (R80). Do not rebuild them.
