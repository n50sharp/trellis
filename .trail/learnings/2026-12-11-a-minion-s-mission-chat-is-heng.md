---
title: "A minion's mission chat is read back from the ledger, not held in memory"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_0c8c394f
cost: { minutes: 18, tokens: 287774 }
id: l-095e4c98
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/r196_minion_missions.test.ts
  - aux/packages/mission/src/minionui/r196_mission_chat.test.ts
  - aux/packages/mission/src/minionui/r205c_chat_view.test.ts
  - aux/packages/mission/src/minionui/ui.ts
---

Decided: GET mission chat (mission/src/minionui/ui.ts missionChat -> missionSessionReader + missionLines) is a view of the ledger: sessions mission:<id>, mission:<id>:2... (owner words from 'steer' events and talk turns' prompts; agent replies), task_progress events with that mission_id, plus the in-memory feed and approvals. The page also appends its own record of what was typed (missionChatRecord: kind follow_up, payload.mission_chat true), because words the runner answers in code (approve, skip, stop, worked) never reach the session; aux-node wire_ui_minion.ts createMinionMissionWords records its approve/deny line the same way. New chat is only a hide-before time per mission in <state>/minion-mission-chats.json. Ruled out: a new ledger kind (the core's kind list is closed); recording as 'steer' (trust/audit.ts lists steer as an owner override and the runtime already writes one, so it would count twice); follow_up has no reader that rebuilds agent history. Showing every assistant_msg of the session: step turns answer in the runner's protocol ('Step done: yes') and watch checks would flood the chat, so only turns the owner spoke in show a reply; the step lines cover the rest. Watch out: ui.ts finds the owner's words by the first words of run.ts #talkText ('The owner is talking to you in this mission's chat') and mission_session.ts ownerWords ('The owner (x) said: '); change either and the overlord's words vanish from the view (r205c_chat_view.test.ts runs the real runner to catch it). A talk answer is both an assistant_msg and a task.progress line, shown once (the progress line, which says what still waits). After a NODE restart the Talk to list is still memory only (machineWork, createTaskTracker), so a mission's chat shows there again only when that mission sends new work; the lines themselves are kept.
