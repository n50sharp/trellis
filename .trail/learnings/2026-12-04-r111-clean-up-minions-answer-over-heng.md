---
title: "R111 clean-up: minions answer over terminal.run cleanup_op, finished means done/failed only"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_2c0b126b
cost: { minutes: 12, tokens: 26974 }
id: l-0a4663f1
scope: repo
status: active
replaces: l-adc9766f
src: agent
touches:
  - aux/packages/mission/src/cleanup/node.ts
  - aux/packages/mission/src/cleanup/service.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/cleanup_hook.ts
  - aux/packages/mission/src/kanban/project.ts
  - aux/packages/aux-node/src/cleanup_minion_wiring.test.ts
  - aux/packages/aux-node/src/cleanup_remote_wiring.test.ts
  - aux/packages/aux-node/src/cleanup_wiring.test.ts
---

Decided: (1) A mission counts as finished only when it is done, failed, archived or gone (missions.ts unfinishedMissions: list({}) minus done/failed). The first cut used state==='running' and so cleared the window ids of blocked/planned/judging missions, permanently (cleared-card-panes.json), which broke 'go to app' and chat task steering after resume. (2) A kanban card's window is judged on the machine it belongs to: KanbanProjection.paneRefs now carries the card's minion; a card of the main machine is judged against the overlord's own pane list, a minion's card against that minion's own list (remote.livePanes), and a minion that does not answer, or a card with no machine, is never judged (MissionCardRef.pane_live null). Cards of unfinished missions are not even asked about. (3) GET leftovers lists all machines grouped by machine: mission/src/cleanup/remote.ts rides the channel pane actions already use (fleet.send kind terminal.run, command cleanup_op, answered by terminal.out cleanup_result), so no new fleet kind and no core change. createCleanupRemote (overlord) sends list/clean/panes with the ids of the unfinished missions; createCleanupMinion (startMinion) answers. Ids carry the machine's Team name (label) as machine part; the minion swaps its host name for the label both ways. A minion never calls a mission's app finished until the overlord has said which missions are unfinished (that word rides every request), so apps of finished missions on minions are found and closed (after the owner's yes), apps of blocked missions are not listed. (4) Still: no new ledger event (core validates kinds against schema/v1/events.json); the pane id is hidden through KanbanProjection.clearPaneRef and the pair kept in <state>/cleared-card-panes.json; every clear goes to <state>/cleanup-log.jsonl (who, when). Bus handlers cleanup.list/cleanup.clean, toolset 'cleanup' in DEFAULT_AGENT_TOOLSETS, loop.ts core.cleanupList/cleanupClean stay as in the earlier learning. Ruled out: a new fleet kind or a fleet.request kind (core whitelists them); judging minion cards against the overlord's pane list. Watch out: missions.ts must NOT subscribe to terminal.run / terminal.out itself: ui_wiring.test.ts, wire_ui_minion.test.ts and wire_ui_overlord.test.ts count exactly one subscription of each kind (and take the first terminal.out one), so the two ends register in aux-node/src/cleanup_hook.ts (setCleanupMinion, setCleanupOut) and wire_ui_minion.ts / wire_ui_overlord.ts hand the payload over. wire_ui_minion.ts also returns early on isCleanupOp payloads, otherwise its terminal would run the command 'cleanup_op' as a shell command; wire_ui_overlord.ts returns early on cleanup_result so the terminal service never sees it. The hooks are module-level (one node per process, like setLocalSteer). A silent minion costs a 15 s wait per sweep (ctx.cleanupTimeoutMs shortens it in tests). Files outside owns edited: aux-node missions.ts, cleanup_hook.ts, wire_ui_minion.ts, wire_ui_overlord.ts, mission/src/kanban/project.ts.
Decided: cleanup.list / cleanup.clean added to BUS_EXTENSION_METHODS in aux-node/src/agents.ts. Watch out: AgentManager only registers the bus methods named in BUS_EXTENSION_METHODS (peer.onAnyRequest is nulled before), so a handler put into services.busHandlers (missions.ts / wire_services.ts) is never reached by an agent busCall unless its name is listed - the agent tool answers E_UNAVAILABLE in the product while unit tests with a fake core pass. cleanup_wiring.test.ts now asserts every missions.busHandlers key is listed.
