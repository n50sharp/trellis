---
title: capability gap handler wiring
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_90914c50
cost: { minutes: 2, tokens: 58286 }
id: l-d558130e
scope: repo
status: active
src: agent
---

createGapHandler(gap/index.ts) dedupes in memory per mission+task (task) or mission+need (planning); runner/run.ts calls opts.onGap from the sender wrapper on task.blocked capability_gap; plan/turn.ts planGaps() feeds deps.onPlanGap after mission_planned. Watch out: the runner does not know its node id, so wiring must pass minion (run.task.minion is read if present); without it the build task goes to the overlord and needs_change is not sent. Dedupe is per process; T149/wiring may want a ledger-based seen set.
