---
title: Minion wiring must pass chatCancel or a forwarded stop leaves the agent turn running
author: Heng
date: 2026-12-07
branch: v1012-stopx2
id: l-ef669215
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/fleet.ts
---

decided: startMinion in fleet.ts passes chatCancel (-> ctx.agents.cancelTurn) to wireUiMinion in the same ctx.agents spread as chatTurn. ruled out: a source-grep test; wire_learn.test.ts drives the real startFleet minion + exploring session instead. watch out: wireUiMinion's chatCancel is optional, so leaving it out typechecks and the minion's explore ends on a forwarded stop (stopExploringTurn) while the agent turn runs on. Any new optional dep of wireUiMinion needs a startFleet-level test.
