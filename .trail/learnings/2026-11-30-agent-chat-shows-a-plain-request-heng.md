---
title: Agent Chat shows a plain request and a plain answer
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_4b8b75eb
cost: { minutes: 11, tokens: 220315 }
id: l-1e270624
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/chat/plain_v0111.test.ts
  - aux/packages/mission/src/chat/project.test.ts
  - aux/packages/mission/src/chat/project.ts
  - aux/packages/mission/src/ui/goal-check.static.test.ts
  - aux/packages/mission/static/goal-check.css
  - aux/packages/mission/static/goal-check.mjs
  - aux/packages/mission/static/goal-check.test.mjs
  - aux/packages/mission/static/operate.html
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/static/operate.test.mjs
---

Decided: chat/project.ts toMessage() turns task_assigned into one short line 'Asked <machine>: <steps joined by ;>' (requestLine, 140 chars; machine from the task title prefix, else the minion id) and task_result into plainAnswer() (summary JSON unwrapped, pane fences and 'step N:' lines cut). task_progress rows are dropped only when isTraceLine() says so (runner progressLine 'step N: ...', fenced text, 'not running, note kept'); other progress lines such as the R73 waiting-for-approval line stay because card apchat owns approval messages. Ruled out: dropping every task_progress (would hide the approval wait line). Watch out: project.test.ts e2 text changed to 'Asked m-a: watch the flight'; a new trace format from runner/progress.ts must be added to isTraceLine.
Decided: static/goal-check.mjs (mountGoalCheck) owns the one Complete button and Override with a note, in #goal-check-slot next to #mission-picker; it reads GET /judgement, posts /confirm and /override, then re-reads the judgement and calls onChange so operate.mjs reloadSelectedMission() shows Done at once (the 4 s pollSelectedMission only keeps it live and, while judging, re-reads the judgement each tick). startAvailability(mission,{judgement}) says 'Waiting for you: check the goals and press Complete.' when waiting_for_owner, 'Checking result...' otherwise; the Start bar pill (#start-state) toggles the goal check. Agent Chat (assist-panel.mjs setJudgement, .assist-pin above the log) and chat.mjs renderChatMessages (pins the open judgement first, opts.judgementButtons=false hides Confirm/Override) only point at the goal check. Ruled out: removing Confirm/Override from chat.mjs messageActions for everyone, because sidepanel.test.mjs (not ours) and the old index.html page still use them; the Operation page turns them off via the option. Watch out: tests that return the same mission object from the fake fetch mutate state.selectedMission, so reloadSelectedMission sees no change; return copies. Override needs a note (no criterion = ends the mission).
