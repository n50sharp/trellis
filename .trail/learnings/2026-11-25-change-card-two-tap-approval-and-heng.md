---
title: change card two-tap approval and DOM-free model
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_245c6e9b
id: l-db846508
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/change-card.mjs
---

Implemented change-card.mjs, change-card.css, change-card.test.mjs, and card.static.test.ts for T150. Key decisions: (1) Decoupled derivation of pure card state via deriveChangeCardModel so it can be verified DOM-free. (2) Implemented two-tap confirmation for both Approve and Reject with disarming on alternative selection. (3) Handled async dispatch cleanly and integrated background change refresh to reflect rollout status. (4) Enforced textContent-only rendering and ember token styling without overriding page background.
