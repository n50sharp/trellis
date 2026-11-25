---
title: "e2e009 S6 change half wired: gap handler, change_propose over the agent bus, real decide, rollout"
author: Heng
date: 2026-11-25
branch: main
id: l-0daea26d
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/agent-runtime/src/change-tool.ts
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/aux-node/src/wire_changes_minion.ts
  - aux/packages/aux-node/src/wire_changes_overlord.ts
  - aux/packages/fleet/src/changes/intake.ts
  - aux/packages/mission/src/changes/rollout.ts
  - core/e2e/e2e009/rig_test.go
---

Decided: the overlord missions.ts now runs the spec 011 chain that existed only as unit-tested parts: createGapHandler on a local task_blocked capability_gap (candidates collected per poll batch, one per task, skipped when a mission_capability_gap for the task was already seen, so a replay does not raise again); wireChangesOverlord is created before the chat with stateDir (fleet.db, shared with the fleet memory; it was ':memory:') and gapOf (minion -> open gap) so intake.ts fills mission_id/task_id of a proposal from the build task's minion; chat approvals for 'change:' ids call that service's decide (missions.ts imported decideChange from fleet/src/changes/index.ts, a T146 stub that always threw E_UNAVAILABLE); createRollout runs on a local change_decided (not awaited: it waits up to 60 s for task.progress reports) and re-issues the waiting task with its app and a mission body (rollout.ts sent the bare instruction, which the minion mission runner cannot open). Minion: change_propose is an agent-runtime tool (agent-runtime/src/change-tool.ts, toolset 'changes', always offered) that reads skills/<name>/** from the agent's own skills dir and calls the new agent bus method change.propose (agents.ts BUS_EXTENSION_METHODS + AgentManagerOptions.busExtensions, filled from ServicesHandle.busHandlers in main.ts); wire_changes_minion.ts serves it with proposeT1Change because gate.run, gate.report and fleet.send are aux-only (X). Imported change_* are skipped on the overlord (its intake records its own change_proposed). Ruled out: registering changeToolSpec in aux-node (registerTool had no caller; aux-node tools never reach the agent process). Watch out: the skill adopter (T147) is still not wired on minions (no skills store passed), so only the building minion has the skill; the e2e minion agent now has the 'skills' toolset (skill_manage) in rig_test.go, and the rig stops the LXD image's sshd (scenario 4 checks every minion listener is loopback).
