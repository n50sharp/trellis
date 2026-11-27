---
title: One Deny covers the whole mission task
author: Heng
date: 2026-11-27
branch: sf/trellis-harness/t_e199a150
cost: { minutes: 5, tokens: 123860 }
id: l-51ef483e
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/controller/act.ts
  - aux/packages/pane/src/controller/pane.ts
  - aux/packages/pane/src/driver/actions.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/trust_wiring.test.ts
  - aux/packages/pane/src/controller/local_decisions.test.ts
  - aux/packages/aux-node/src/wire_turns.test.ts
---

Decided: an owner Deny is remembered per task id (OwnerDenials in pane/src/controller/denials.ts, one instance per PaneController, handed to every PaneActor). PaneActor.approve() refuses at once with code owner_denied_earlier and raises NO card when the task already has a denial; this covers click/type/navigate and batch (confirmBatch calls approve) on the main machine and on a minion alike, and panes the agent opens itself inherit the task stamp (pane.ts open) so they are covered too. The tool result text (OWNER_REFUSED_MESSAGE) tells the agent: no retry, no workaround, end the step as blocked. missionAgentPort (aux-node/wire_turns.ts) asks PaneController.ownerDenied(task) after the turn and returns capability_gap, so the runner ends the task blocked (run.ts capability_gap path) even if the agent's final text does not say CAPABILITY_GAP; if the agent keeps working after the Deny the turn is cancelled after graceMs (15 s). Ruled out: scoping by pane id (a new pane escaped the denial, the live bug) and by action digest (the agent rephrased the click each time). Watch out: only the owner Deny is remembered, not timeout/expired; the memory is cleared in closeForTask when the task ends, so a rerun of the same task id asks again; owner-chat turns skip approve() on purpose (the owner asked for it).
