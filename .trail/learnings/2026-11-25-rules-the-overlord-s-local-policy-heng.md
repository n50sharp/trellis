---
title: "rules: the overlord's local policy_applied belongs to the overlord row"
author: Heng
date: 2026-11-25
branch: land-s14
id: l-8a4dee51
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/rules/api.ts
---

decided: the Rules page (aux/packages/mission/src/rules/api.ts) attributes the overlord's own local policy_applied event to the overlord row, not to a minion, so the 'applied on' column reads right after a push. Found by e2e009 F1. watch out: the overlord applies its own rules locally; no policy.push offer reaches it, so its row must be fed from its own ledger kind.
