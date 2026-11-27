---
title: "Mission archive, cleanup, and Operation picker toggle"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_78c0fa21
id: l-b210365b
scope: repo
status: active
replaces: l-07c456c4
src: agent
touches:
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/aux-node/src/missions.ts
  - core/internal/events/events.go
  - schema/v1/events.json
  - aux/packages/mission/src/store/store.ts
---

Added mission_archived and mission_unarchived ledger events (core/internal/events/events.go, schema/v1/events.json) and archived/archived_at/archived_by columns on missions in aux/packages/mission/src/store/store.ts with projection replay in projection.ts and idempotent archive/unarchive in api.ts. GET /mission/api/missions filters out archived missions by default unless ?include_archived=1 is passed (routes.ts), so both overlord and minion pages hide archived missions. Archiving a running mission in aux/packages/aux-node/src/missions.ts cancels remote minion tasks via fleet.send task.cancel, cancels local overlord tasks via localMissionRunner.cancelTask (wrapping runner.agents to capture cancelTurn since fleet.ts selfSend does not subscribe to task.cancel on the bus), closes open panes via close_app or localPanes.close (matching getSelfId() or 'overlord'), and transitions the mission to failed before archiving. Operation page (operate.html/operate.mjs) adds Menu 'Archive this mission' and 'Clean up old missions...' confirm dialogs, a 'Show archived' toggle, and 'Restore' button; archiving the selected mission selects the newest remaining mission. Watch out: FakeElement in operate.test.mjs uses toggle.dispatch('change'), not dispatchEvent.
