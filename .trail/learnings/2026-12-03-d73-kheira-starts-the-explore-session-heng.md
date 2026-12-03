---
title: "D73: Kheira starts the explore session herself; the agent turn runs by time"
author: Heng
date: 2026-12-03
branch: sf/trellis-harness/t_72cdd3d1
cost: { minutes: 20, tokens: 315800 }
id: l-a7d0022e
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/explore_d73.test.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/types.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/explore_assist.test.ts
  - aux/packages/mission/src/assist/explore_chat.test.ts
---

Decided: 'explore this app' in Agent Chat is run by code, not by the model. mission/src/assist/explore_chat.ts (matchExplore, chooseExplorePane, createExploreChat) picks the pane (canvas app, else the only owner_open_app pane, else asks), starts the session through nodeExploreSession() in aux-node/src/wire_learn.ts (same startWatch as app_learn, ONE card, any mode: anyMode on startWatch and ApiLearnService.start), and only then runs the agent turn; denied = plain line, no turn. The main machine is hooked via AssistDeps.exploreChat (assist.ts answerTo, wired in wire_ui_overlord.ts); a minion gets the same text plus a '[canvas-pane: id]' hint line and runs it in wire_ui_minion.ts exploringTurn. Time not steps: the agent runtime is a separate process, so a module flag cannot reach it; every explore turn starts with the marker '[kheira-explore <session> until=<ms>]' (agent-runtime/src/types.ts exploreMark/parseExploreMark) and loop.ts beforeToolCall lifts the tool_calls cap, refuses skill_manage ('save it with app_learn save') and hard-stops tool calls after until. Kheira sends 'keep exploring, N minutes left' follow-ups while the session is active; 3 turns in a row that end by themselves with no new step end it. At the end finish() stops the session and saves the rest under the app name; closing chat line lists skills from the cumulative 'ended' map. Ruled out: a chat.send/aux-api schema field for the cap (outside the card), putting the matcher in agent_chat_route.ts (the prompt there already carries the task-context note), telling the model to call app_learn start (that was the bug). Watch out: LearnPaneController.list rows now carry source/agent_id/in_canvas (PaneInfo has them); the watch owner is the pane's agent_id so the agent's own app_learn save/stop still match (mine() also includes the agent's watched panes); agentTurn.remote wait raised to 20 min for minions; the helper path (no 'to', overlord-assist profile) is NOT covered, only machine agents; explore mode check is dropped for explore only, plain Watch/Learn and Learn API stay Apprentice.
