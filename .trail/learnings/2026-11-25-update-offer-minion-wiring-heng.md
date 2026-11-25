---
title: update.offer minion wiring
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_273f89eb
cost: { minutes: 2, tokens: 57429 }
id: l-a20c14ba
scope: repo
status: active
src: agent
---

wireTailMinion builds createUpdater from port.call/ledgerAppend and subscribes update.offer, calls resume() at start. fleet.ts passes no stateDir, so the pending-update file falls back to <tmpdir>/trellis-aux-state (tests set TMPDIR); fleet.ts should pass ctx.stateDir. fleet.test.ts:142 asserts the subscribed kinds list and now needs update.offer added (not owned by T183).
