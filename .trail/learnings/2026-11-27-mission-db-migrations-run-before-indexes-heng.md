---
title: mission.db migrations run before indexes on new columns
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_99884dcf
cost: { minutes: 2, tokens: 42096 }
id: l-54471ece
scope: repo
status: active
src: agent
---

Decided: MissionStore.migrateMissions() adds missing missions columns (idempotent, via PRAGMA table_info) then creates missions_archived (MIGRATED_INDEX_SQL); DERIVED_SQL no longer indexes migrated columns. Cause of D2: DERIVED_SQL indexed archived before ALTER ADD COLUMN, so old mission.db threw 'no such column: archived' every start. Checked fleet/assist/kanban/browserext: no ALTER TABLE anywhere else, so no same bug. Not found: why ryzen self-recovered (likely a resetDerived/rebuild dropping the table); watch out: any new indexed column must go in migrateMissions, not DERIVED_SQL. Test: store.test.ts 0.9.21-shaped db.
