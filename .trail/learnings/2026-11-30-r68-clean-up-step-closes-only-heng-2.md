---
title: "R68 clean-up step closes only the mission's own apps (PLAIN_REPLY now imported)"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_52ef6e94
cost: { minutes: 3, tokens: 53122 }
id: l-980be831
scope: repo
status: active
replaces: l-87cdd2b0
src: agent
touches:
  - aux/packages/aux-node/src/wire_services.test.ts
  - aux/packages/aux-node/src/wire_services.ts
  - aux/packages/mission/src/plan/cleanup.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/plan/index.ts
  - aux/packages/mission/src/plan/plan.test.ts
  - aux/packages/mission/src/plan/plan_failure.test.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/plan/work.ts
  - aux/packages/mission/src/runner/progress.ts
---

Decided: only the owner's clean-up step closes a mission's apps; a task's end closes nothing (runner/run.ts no longer calls host.close at task end). plan/cleanup.ts isCleanupStep decides what is a clean-up step (anchored at the start, <=160 chars, so 'Clean up the form data' does not match). plan/fanout.ts missionStart makes clean-up tasks LAST, one per machine, body.cleanup=true; plan/work.ts takeWork does the same for a chat instruction. The runner's #cleanup calls AppHost.closeMission({mission_id, sessions}); wire_services.ts paneAppHost.closeMission closes panes the host opened for the mission, panes whose controller stamp has mission_id, and unstamped panes opened in a session the runner saw for that mission, and skips stamp.source owner_open_app / opened_by (owner-opened apps, attached tabs, pre-existing panes stay). Ruled out: closing via PaneController.closeForTask (closes at task end, knows no mission); editing pane/ (not owned). Planner owner text: plan/turn.ts planningPrompt now imports PLAIN_REPLY from chat/plain_reply.ts (D38/D39/R69, merged on main) and tells the planner a gap's 'need' follows it; plainPlanFailure stays a fixed outcome-first line with no ids or codes (plan_failure.test.ts asserts both). Do not copy the constant. Watch out: (1) owner Deny no longer clears at task end (closeForTask did that). (2) pane tests with the fake core share ONE browser stream: closing one pane ends all, use isolatedApi in wire_services.test.ts. (3) clean-up tasks queue behind a machine's other tasks; #cleanup also waits up to cleanupWaitMs for the mission's running tasks. (4) aux-node fleet_status.test.ts 're-announces on the refresh timer' (D30) is timing-flaky under machine load; rerun once before suspecting a change.
