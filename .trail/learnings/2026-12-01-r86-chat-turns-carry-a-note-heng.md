---
title: "R86 chat turns carry a note of the machine's mission work"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_57dd992c
cost: { minutes: 13, tokens: 186538 }
id: l-a4333498
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/chat/task_context.test.ts
  - aux/packages/mission/src/chat/task_context.ts
  - aux/packages/aux-node/src/r86_chat_context.test.ts
  - aux/packages/aux-node/src/minion_chat.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/runner/cap_text.ts
  - aux/packages/mission/src/chat/plain_reply.ts
  - aux/packages/mission/src/runner/progress.ts
  - aux/packages/mission/src/minionui/ui.ts
  - aux/packages/aux-node/src/agent_chat_route.ts
---

decided: mission/src/chat/task_context.ts builds the note (buildTaskContext, withTaskContext, createTaskContext) from a process-wide recorder (machineWork) that fleet.ts feeds: intake() records task.assign, and the inner ledgerSender of startMinion (and selfSender of startOverlord) records task.progress/result/blocked AFTER the mission runner (run.ts sender) has added detail/step/steps, so the plain R87 cap line is what the chat shows. Findings come from createFindingsFeed (ledger.read kinds mission_finding, forward cursor, text only); the minion page also fills notes from toolFeed.list when a task has no progress notes. The note goes first, then the plain-reply rule (withPlainRule, once), then the owner's words last and unchanged. Three paths: wire_ui_minion.ts createAgentTurnMinion runTurn (agent_turn from the overlord), createMinionChat.ask (minion page, plain:false so no new rule there), agent_chat_route.ts createAgentTurnRouter self path (context dep, default setSelfTaskContext set by startOverlord when it has a self runner). All quoted text sits in ONE fenceUntrusted block (source mission-task-records) after redactText; the head line stays outside. Cut to 1500 chars: oldest tasks go first, older tasks one detail level tighter, never an unclosed fence. ruled out: a cache (built per turn, the card says never older than 5 s); editing wire_ui_overlord.ts (not owned) - hence the setSelfTaskContext hook; per-task note in wire_turns.ts (the router already sees every self turn). watch out: session ids starting work: (watch checks answer JSON) get no note; a note that cannot be built returns empty and never fails the owner's turn; the recorder is in memory since node start (same as the page's task tracker), so a restarted minion has no history until new tasks run; the overlord process only has records for steps its own self runner ran.
