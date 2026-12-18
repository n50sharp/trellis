---
title: "bk1b: every machine runs the backup schedule, off works, Overlord lists last backups"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_14ab034a
cost: { minutes: 12, tokens: 112703 }
id: l-150c2d3b
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/config.test.ts
  - aux/packages/aux-node/src/wire_tail_overlord.test.ts
  - aux/packages/mission/src/backup/schedule.test.ts
---

Decided: one startBackupSchedule (wire_tail_overlord.ts) is used by the Overlord (wireTailOverlord) and by startMinion (missions.ts), so a minion's aux calls its OWN core's backup.run daily with aux.toml [backup] target and keep (before, createBackupSchedule got only schedule: target/keep were ignored). 'off' (any case, or schedule = false) is normalised in config.ts backupSchedule(); createBackupSchedule treats it as a schedule that never arms a timer (isBackupOff in mission/src/backup/schedule.ts), and runNow still works so the page's Run now button keeps working. The Overlord now passes its schedule into handleBackup, so POST /mission/api/backup/run uses the configured target/keep and GET shows next_run (before it was always null). GET /mission/api/backup adds machines[{node_id,last|null}]: noteBackup() in wireTailOverlord.feed() keeps the newest backup_run per node_id from both ledger cursors (local and imported); machines known from fleet.status with no backup show last:null. Tried and ruled out: a separate call or new network path (the Overlord already imports each minion's backup_run, bk0 evidence 8); a throw on 'off' in the wire file (the schedule object is still needed for next_run/runNow). Test seam: MissionsContext.backupClock {now,setTimer}. Watch out: a minion with no owner.pub makes every scheduled backup.run fail, and the timer path in schedule.ts arm() swallows the error (runNow().catch(() => {})), so a failing minion backup is silent here; it shows only if core appends a backup_run with ok=false. NOT done: the page (later UI card), set-key distribution (bk1a core), fleetd rewind (bk1c). Local events fed with no node_id fall back to the node's own id or 'local'.
