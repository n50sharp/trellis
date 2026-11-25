---
title: tail overlord wiring hooks into missions.ts
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_b45278c3
cost: { minutes: 4, tokens: 85499 }
id: l-09bb80cd
scope: repo
status: active
src: agent
---

wireTailOverlord returns a Disposer with feed(ev) and http(req,res). missions.ts (edited though not in owns: no other hook exists) calls feed for every event of both ledger cursors before skipImported, and chains http() right after ops.http. Backup route answers 503 when handleBackup (T185 stub) returns false, so it never 404s. versionsOf is sync so versions are cached from core.hello + fleet.status every 30s.
