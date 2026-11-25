---
title: restore deletes aux dbs by default path
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_9ce08fb6
cost: { minutes: 3, tokens: 41653 }
id: l-56138ca4
scope: repo
status: active
src: agent
---

Restore now resolves the aux state dir itself (auxStateDir: TRELLIS_AUX_STATE, else /var/lib/trellis/aux/state or ProgramData\Trellis\aux\state) when cfg.AuxState is empty, so a plain 'trellisd restore' drops stale projection dbs. Test asserts the head hash survives and restore_done chains on it (backup/restore.go, restore_test.go).
