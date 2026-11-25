---
title: "Overlord mission projections read minions' imported events; alerts hold cards; finding evidence in the agent tool"
author: Heng
date: 2026-11-25
branch: main
id: l-537940f9
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/kanban/project.ts
  - aux/packages/tools/src/mission.ts
  - aux/packages/tools/src/registry.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/aux-node/src/api.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/fleet/src/dispatch/consume.ts
---

Decided: aux-node missions.ts pollOnce keeps two cursors: local ledger by seq, minions' replicated events by import_seq (MissionsCorePort.ledgerReadImported = ledger.read filter.imported). Imported task_* are skipped (skipImported): the overlord E31 queue records its own task_* from task.* messages and the minion copies arrive ~1 s later, so a stale task_progress would move a done card back. pane_opened/pane_action (card pane_id/last_step) and mission_finding (alerts) exist only on minion ledgers. Decided: alert rows go through a NotificationsPort wrapper in missions.ts that also appends a 'notification' ledger event (the E29 row, replayed on restart) and calls KanbanProjection.setOpenAction (was never called: alerts never moved a card to Needs you); eventTask maps a chat event to its task. KanbanProjection.minionBoard accepts 'minion:<id>' (the side panel query form). mission_finding (tools/src/mission.ts, the tool the agent actually runs) takes evidence [page_text|screenshot]: page_text via the pane host snapshot of ToolContext.mission.pane_id (now passed runner -> missionAgentPort -> chat.send -> turn.run), stored with core blob.put (agent-runtime ToolCore.blobPut now set, also used for cut tool results); screenshot takes a sha256 ref from pane.act screenshot (unverified live). fleet consume.ts keeps task.blocked detail on task_blocked. Ruled out: calling the aux-node findings handler from the agent (aux.v1 handlers are not reachable from the agent process). Watch out: the 'notification' kind is not in schema/v1/events.json.
