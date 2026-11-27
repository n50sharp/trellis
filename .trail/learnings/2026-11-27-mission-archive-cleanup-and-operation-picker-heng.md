---
title: "Mission archive, cleanup, and Operation picker toggle"
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_78c0fa21
id: l-07c456c4
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.test.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/store/api.ts
  - aux/packages/mission/src/store/projection.ts
  - aux/packages/mission/src/store/store.test.ts
  - aux/packages/mission/src/store/store.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/src/web/types.ts
  - aux/packages/mission/static/operate.css
  - aux/packages/mission/static/operate.html
---

Added mission_archived and mission_unarchived ledger events (core/internal/events/events.go, schema/v1/events.json) and archived/archived_at/archived_by columns on missions in aux/packages/mission/src/store/store.ts with projection replay in projection.ts and idempotent archive/unarchive in api.ts. GET /mission/api/missions filters out archived missions by default unless ?include_archived=1 is passed (routes.ts), so both overlord and minion pages hide archived missions. Archiving a running mission in aux/packages/aux-node/src/missions.ts cancels active tasks via task.cancel, closes open panes via close_app or localPanes.close, and transitions the mission to failed before archiving. Operation page (operate.html/operate.mjs) adds Menu 'Archive this mission' and 'Clean up old missions...' confirm dialogs, a 'Show archived' toggle, and 'Restore' button; archiving the selected mission selects the newest remaining mission. Watch out: FakeElement in operate.test.mjs uses toggle.dispatch('change'), not dispatchEvent.
