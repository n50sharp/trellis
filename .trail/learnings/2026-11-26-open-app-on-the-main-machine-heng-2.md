---
title: Open app on the main machine supersedes the minions-only rule
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_b0b0a212
cost: { minutes: 1, tokens: 1745 }
id: l-45b0cbd3
scope: repo
status: active
replaces: l-dcfd566f
src: agent
touches:
  - aux/packages/mission/src/openapp/service.ts
---

Supersedes l-dcfd566f (overlord answered 400 E_BAD_REQUEST, local pane ruled out): the overlord IS now a valid Open app target. service.ts routes an overlord id to deps.askLocal (never fleet.send); no controller -> 409 E_PANE_UNAVAILABLE. Full chain and watch-outs: learning l-4b419733 (open-app-on-the-main-machine).
