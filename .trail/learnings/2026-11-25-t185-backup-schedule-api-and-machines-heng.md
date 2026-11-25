---
title: "T185 backup schedule, API, and Machines backup card"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_eceb34e9
id: l-b1c2917e
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/backup/api.ts
  - aux/packages/mission/src/backup/schedule.ts
  - aux/packages/mission/static/backup-card.mjs
---

createBackupSchedule in aux/packages/mission/src/backup/schedule.ts uses an async IIFE for runNow() so opts.call('backup.run') starts synchronously and shares an inFlight promise to prevent concurrent runs. handleBackup in api.ts routes GET /mission/api/backup (delegating to backup.status + schedule.nextRun()) and POST /mission/api/backup/run (delegating to schedule.runNow() when present). renderBackupCard in static/backup-card.mjs renders into #backup-slot with textContent only, using ember.css tokens (--block-text for failures and init-key prompt) and .card.
