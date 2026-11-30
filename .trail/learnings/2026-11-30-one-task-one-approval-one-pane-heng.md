---
title: "One task, one approval, one pane per machine and mission"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_cbbcabf9
cost: { minutes: 19, tokens: 292965 }
id: l-bc0204ea
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/mission_end_panes.test.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_services.test.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/aux-node/src/wire_trust_minion.ts
  - aux/packages/aux-node/src/wire_trust_overlord.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/handoff_v0111.test.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/plan/plan.test.ts
---

Decided (D48/D49, v0.11.1, testrun 6): the owner's steps for ONE machine are ONE E31 task. plan/fanout.ts missionStart groups plan rows by assignee: body.steps = the steps in step order, clean-up steps moved last, body.cleanup_last=true when work comes first (a lone clean-up keeps body.cleanup=true). Key = <mission>/<lowest step_no>; every step->task link points at that task. R68 stays: a machine of the plan with no clean-up of its own gets a pure cleanup task created AFTER all work tasks (key <mission>/<cleanup step>/<assignee>); a capability: step adds every online machine. plan/work.ts takeWork does the same for take_work with steps (endsWithCleanup). assist/assist.ts HANDOFF_HELP/handoffPrompt ask the helper for ONE take_work per machine with all steps; handOff() refuses a second non-clean-up hand-off to the same node in one request (handedNodes), because a model picks the order each turn and the minion runs tasks in arrival order (that is how clean-up arrived 2nd). runner/run.ts: one Apprentice approval per mission per machine (#approved by mode, #asking shares one question; Deny is never remembered; modeChanged()/endMission() forget it), one pane per app per mission (#panes + host.isOpen), cleanup_last closes the mission's apps after the agent turn ends well (not after a failure), turnText lists the mission's open panes (host.openPanes) so the agent does not pane_open the same app again. aux-node: paneAppHost reuses a mission's pane per origin (never owner_open_app or attached tabs), overlord wireTrustOverlord createMissionEndPush pushes the EXISTING mission.mode kind with ended:true (the core schema needs mission_id, minion, mode, sop_names, sop_allow, set_by, at, seq, extras allowed) to every node that ran the tasks, on done/failed (mission_state_change) or mission_archived, once per mission, and sweepEnded() repeats it at overlord start; wire_trust_minion onMissionEnded/onMissionMode registries let missions.ts localMissionRunner call runner.endMission / modeChanged without touching fleet.ts. Ruled out: a new core fleet kind (card forbids); merging a second hand-off into the first task (it has already run); reuse inside the agent's own pane_open (tools/src/pane.ts and pane/src are not ours) - the agent is told the open panes in the turn text instead. Watch out: reuse ignores agent identity, so a pane opened under one agent is handed to the next task's agent; fine on a minion (one default agent) but check leases if several agents run a mission. A machine offline during the ended push only closes its panes at the next overlord start (sweepEnded). Pending approvals of an ended mission are not cancelled here. Three old tests encoded one-task-per-step or one-pane-per-task (trust/modes_r73.test.ts, aux-node/src/wire_services.test.ts) and were changed minimally.
