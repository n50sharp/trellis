---
title: R68 clean-up closes only mission apps; plan failure lines plain
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_52ef6e94
cost: { minutes: 1, tokens: 41232 }
id: l-fa3d7845
scope: repo
status: active
replaces: l-980be831
src: agent
---

Decided: only the owner's clean-up step closes a mission's apps; a task's end closes nothing (runner/run.ts no longer calls host.close at task end). plan/cleanup.ts isCleanupStep decides what is a clean-up step (anchored at the start, <=160 chars, so 'Clean up the form data' does not match). plan/fanout.ts missionStart makes clean-up tasks LAST, one per machine, body.cleanup=true; plan/work.ts does the same for a chat instruction. The runner's #cleanup calls AppHost.closeMission({mission_id, sessions}); wire_services.ts paneAppHost.closeMission closes panes the host opened for the mission, panes whose controller stamp has mission_id, and unstamped panes opened in a session the runner saw for that mission, and skips stamp.source owner_open_app / opened_by (owner-opened apps, attached tabs, pre-existing panes stay). Ruled out: closing via PaneController.closeForTask (closes at task end, knows no mission); editing pane/ (not owned). Planner owner text: plan/turn.ts planningPrompt imports PLAIN_REPLY from chat/plain_reply.ts (do not copy it) and tells the planner a gap's 'need' follows it. plainPlanFailure (turn.ts) now maps EVERY plan_invalid reason to one short plain line: unknown app, offline minion (parsePlanReply names the node id), missing app_origin (a schema field name), empty steps, and a catch-all 'one of the steps was not usable' for the rest (bad assignee, missing instruction, criterion_refs). Only 'invalid JSON: ...' keeps its detail, because aux-node missions.test.ts (not owned) asserts that text. The first version passed the raw reason through and leaked ids/field names; plan_failure.test.ts now runs every parsePlanReply reason through the 'no ids or codes' check. Watch out: (1) owner Deny no longer clears at task end (closeForTask did that). (2) pane tests with the fake core share ONE browser stream: closing one pane ends all, use isolatedApi in wire_services.test.ts. (3) clean-up tasks queue behind a machine's other tasks; #cleanup also waits up to cleanupWaitMs for the mission's running tasks. (4) aux-node fleet_status.test.ts 're-announces on the refresh timer' (D30) is timing-flaky under machine load; rerun once before suspecting a change. (5) a new parsePlanReply error string needs a case in plainPlanFailure or it shows the catch-all.
