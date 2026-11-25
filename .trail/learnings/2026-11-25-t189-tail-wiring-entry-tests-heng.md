---
title: T189 tail wiring entry tests
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_8781e056
cost: { minutes: 1, tokens: 3791 }
id: l-ef9edff4
scope: repo
status: active
src: agent
---

Decided: tail_wiring.test.ts boots two real startServices (overlord with canvas + aux.toml updates dir, minion) over fake cores joined by an in-memory hub; minion ledger events are mirrored to the overlord ledger so rollout.feed sees update_result. Overlord pollMs must be small (100) or POST /updates/rollout waits ~60s for the ledger cursor. ESM cannot spy wireTailOverlord/wireTailMinion, so once-only is asserted by counting the minion update.offer subscription and call sites in fleet.ts/missions.ts. Go tail_wiring_test.go asserts backup, restore, ctl stage and doctor via run() give no stub text. Watch out: the fake core must answer ledger.query and ledger.read for GET /rules. Flipped 12 aux-api.json implemented:false to true; T186 updates view is cancelled.
