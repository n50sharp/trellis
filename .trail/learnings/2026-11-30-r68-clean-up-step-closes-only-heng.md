---
title: "R68 clean-up step closes only the mission's own apps"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_52ef6e94
cost: { minutes: 15, tokens: 225042 }
id: l-87cdd2b0
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/cleanup.ts
  - aux/packages/mission/src/plan/index.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/runner/types.ts
  - aux/packages/mission/src/openapp/service.ts
  - aux/packages/mission/src/canvasstate/state.ts
  - aux/packages/mission/src/plan/parse.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/plan/work.ts
---

Decided: only the owner's clean-up step closes a mission's apps; a task's end closes nothing any more (runner/run.ts no longer calls host.close at task.result/blocked/watch first look, and the old #closeCanvas is gone). A step is a clean-up step when plan/cleanup.ts isCleanupStep(instruction) says so ('Step 5: clean up', 'close the apps', anchored at the start, <=160 chars, so 'Clean up the form data' or 'close the popup' do not match). fanout.ts missionStart creates clean-up tasks LAST and one per machine (the plan's minion: assignees; every online machine when a capability: step exists), body.cleanup=true, key <mission>/<step>/<assignee>; work.ts takeWork does the same for a chat instruction (every online machine). The runner hook sees body.cleanup, opens no app, and #runMission runs no agent turn: #cleanup calls AppHost.closeMission({mission_id, sessions}) and ends done with 'Closed N apps this mission opened.' wire_services.ts paneAppHost.closeMission closes panes the host opened for the mission, panes whose controller stamp has mission_id, and unstamped panes opened in a session the runner saw for that mission (agent pane_open in a chat_work turn has no stamp). It skips stamp.source owner_open_app / opened_by, so an owner-opened app, an attached tab and any pane open before the run (never stamped with the mission) stay. Ruled out: closing by listing PaneController.closeForTask per task (it also closes at task end and cannot be told a mission); editing pane/ to add closeForMission (not owned; the optional PaneOpener.list/get read the stamp instead). Watch out: (1) the PLAIN_REPLY constant (mission/src/chat/plain_reply.ts) is on branch sf/trellis-harness/t_0787a336 (D38/D39/R69), NOT in this base, so plainPlanFailure in plan/turn.ts was made one short plain line without importing it; once that branch is merged, plan prompts/replies should import PLAIN_REPLY instead. (2) controller.closeForTask also cleared OwnerDenials and taskSessions at task end; that no longer happens, so an owner Deny keeps covering the task id on a re-run. (3) fake core in pane tests shares ONE browser stream: closing one pane ends all of them as 'exited' a tick later; use a per-pane stream (isolatedApi in wire_services.test.ts) when asserting that some panes survive. (4) clean-up tasks queue behind the machine's other tasks (one task per agent at a time) and #cleanup also waits up to cleanupWaitMs for the mission's running tasks on the node.
