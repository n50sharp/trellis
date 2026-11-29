---
title: R50 chat instructions become mission work
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_05039a98
cost: { minutes: 12, tokens: 195430 }
id: l-35bd630a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/plan/work.ts
  - aux/packages/mission/src/chat/work.ts
  - aux/packages/aux-node/src/agent_chat_route.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/findings/consume.ts
  - aux/packages/aux-node/src/wire_ui_overlord.test.ts
  - aux/packages/mission/src/assist/api.ts
---

Decided: a machine agent (Talk-to / @name) or the Mission agent accepts a chat job by replying JSON take_work{instruction,steps?,watch?{every_minutes,until},report_when} (mission_take_work as a reply protocol: no new minion tool, the agent_turn route is unchanged). assist.ts answerTo prepends workPreamble() only when deps.work AND a mission_id exist (api.ts now falls back to the selected mission for a to: message), then acceptWork() calls AssistWork.take -> router.takeWork (missions.ts web.takeWork -> plan/work.ts takeWork): ONE task on minion:<node> under the mission, same fleet task ledger / kanban card as a plan step; chat_work:true in the body lets runner/run.ts run with no planned app (no pane opened; the agent opens apps itself) and turnTextFor adds steps/watch/report_when. Watch jobs live in chat/work.ts ChatWork (JSON file <stateDir>/chat-work.json, reloaded by load() after a restart; ONE check at a time via machineTurn session work:<id>; posts only on not-met->met and again every 12 checks; stops on stop/mission done|failed|archived/until; an alert is posted by assist.postAgent and recorded by web.recordFinding so the Mission brief lists it). Ruled out: a never-ending task per watch (kanban card spam, GoalJudge would judge a running forever task) and a new sqlite table (JSON file is enough). Watch out: a draft mission must go draft->planned->running (the real Missions store rejects draft->running; the fake in plan.test.ts does not check it, missions.test.ts does); the watch task card itself ends done after its first look while the watch continues; 'stop' and 'status' are matched by regex before the agent turn (STOP_RE/STATUS_RE in assist.ts), and 'how is it going' is answered from the job state, not the model.
