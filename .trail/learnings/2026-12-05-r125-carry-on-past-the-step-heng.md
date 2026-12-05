---
title: "R125 carry-on past the step limit, waits free, learned skills named per turn"
author: Heng
date: 2026-12-05
branch: sf/trellis-harness/t_fe4ac82e
cost: { minutes: 23, tokens: 241311 }
id: l-6aa179b4
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/carry_on.ts
  - aux/packages/agent-runtime/src/carry_on_r125.test.ts
  - aux/packages/agent-runtime/src/delegate.test.ts
  - aux/packages/agent-runtime/src/delegate.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/agent-runtime/src/runtime.test.ts
  - aux/packages/mission/src/assist/steps.test.ts
  - aux/packages/mission/src/assist/steps.ts
  - aux/packages/tools/src/index.ts
  - aux/packages/tools/src/pane.ts
---

DECIDED: only an owner chat turn (not cron, not fleet, no turn.run mission) carries on: loop.ts stepLimitOf gives CARRY_ON_TIMES (3) x caps.tool_calls, countStep says 'N steps used; still working on: <ask>' once at the first step past the cap, finalizeTurn asks 'Keep going?' at 3x (words in agent-runtime/src/carry_on.ts). Delegate children go through the same two functions (delegate.ts ParentTurnHandle). Waits are tools/src/pane.ts isWaitCall (pane_act kind wait, or a batch of only waits): not counted, not blocked. The line is a ledger assistant_msg with payload progress:true plus a bus message_end with progress; it never joins the model transcript, and the rebuild in loop.ts MUST keep skipping progress rows, else it lands between a tool call and its result and the rebuild marks the call interrupted. mission/src/assist/steps.ts shows it in the live step feed (the minion page reply only keeps the LAST message_end, so the feed is where the owner sees it). Learned skills: loop.ts ownerAppSkillsNote adds skills/src/learned.ts block with compiler.addContext (rides the user message; the ledger user_msg stays the owner's words). Owner's pane = panes in a canvas (whoever opened them), else owner_open_app / browser_ext. 'Tried first' is a prompt rule only: the code does not force run_skill. RULED OUT: matchOrigin for learned skills (it ignores the port when the pattern has none); putting the skill list in the prompt text (shows as the owner's words). WATCH OUT: caps.turns and the turn input-token cap are NOT stretched; a profile with a low turns cap still stops with turn_cap before 3x the tool limit.
