---
title: "R111 clean-up: bound on the node in missions.ts, card windows hidden by a state file"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_2c0b126b
cost: { minutes: 11, tokens: 178992 }
id: l-adc9766f
scope: repo
status: active
replaces: l-a7860b18
src: agent
touches:
  - aux/packages/mission/src/cleanup/node.test.ts
  - aux/packages/mission/src/cleanup/node.ts
  - schema/v1/events.json
  - aux/packages/mission/src/cleanup/service.ts
  - aux/packages/mission/src/cleanup/types.ts
  - aux/packages/mission/src/cleanup/sweeper.ts
  - aux/packages/tools/src/cleanup.ts
---

Decided: mission/src/cleanup/node.ts (createNodeCleanup, cleanupBusHandlers) builds finder + service + 10-min sweeper from a node's real pane list and kanban cards; aux-node/src/missions.ts bindCleanup() calls it in startOverlord (sets web.cleanup so GET/POST /mission/api/leftovers answer, cards from KanbanProjection.paneRefs) and in startMinion (panes only; a minion cannot know a mission ended, so missionRunning is always true and it lists only owner-opened apps / attached tabs, closed only when named). The agent tool reaches the node over bus handlers cleanup.list / cleanup.clean (merged in wire_services busHandlers; agent-runtime/src/loop.ts binds core.cleanupList/cleanupClean with busCall), and 'cleanup' is in DEFAULT_AGENT_TOOLSETS so upgradeOldToolsets offers it to overlord/worker profiles. The first sweep on start runs before the ledger is read, so missions.ts runs one more sweep after the first poll (sweepLeftoversOnce). Ruled out: a new ledger event leftover_cleared, because core validates kinds against schema/v1/events.json and we may not edit the schema; instead KanbanProjection.clearPaneRef hides the window id and the node persists the 'task pane' pairs in <state>/cleared-card-panes.json (restored before the ledger replay), and every clear is appended to <state>/cleanup-log.jsonl (who, when). Ruled out: <T>expr casts in loop.ts, node's type-strip mode rejects them (use as). Watch out: the overlord lists only its own machine; remote minions are not queried (no safe channel without touching real minions), so 'all machines' is still local-only. Other kinds (canvas slot, minion pane row, sessions, approvals, chat working) have finder code and tests but no node store is bound to them yet, so they list nothing in the product. Files outside this card's owns were edited to wire it: aux-node/src/missions.ts, wire_services.ts, skills_home.ts, agent-runtime/src/loop.ts, mission/src/kanban/project.ts.
