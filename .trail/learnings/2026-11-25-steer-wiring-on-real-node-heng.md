---
title: Steer wiring on real node
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_80b47a4a
cost: { minutes: 1, tokens: 35781 }
id: l-2f6e8023
scope: repo
status: active
src: agent
---

Decided: the lazy AuxTurns in aux-node/src/wire_services.ts must forward steer, and MissionRunner.agents() (mission/src/runner/run.ts) must forward inner steerTurn, else TaskRunner.steer drops non-mission steers. Watch out: Pick<AuxTurns,...> types hide missing methods in hand-built test doubles.
