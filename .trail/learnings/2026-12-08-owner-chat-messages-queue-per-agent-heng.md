---
title: "Owner chat messages queue per agent session, the panels send while an answer runs, the minion explore has its own agent session"
author: Heng
date: 2026-12-08
branch: sf/trellis-harness/t_334bdab9
cost: { minutes: 3, tokens: 44986 }
id: l-7dee1c1e
scope: repo
status: active
replaces: l-0e77ecd7
src: agent
touches:
  - aux/packages/browser-ext/src/sidepanel_r181.test.ts
---

## Decided
- The runtime keeps refusing a second turn in a busy session (loop.ts runTurn E_CONFLICT); the chats queue instead: turn_queue.ts createChatQueue, a per-key FIFO (MAX_WAITING 8, more is ChatQueueFull -> 409), after Hermes gateway/run_busy.py. A stop is never queued; it drops what waits (ChatDropped).
- One queue key per AGENT SESSION on both sides. Overlord assist.ts ask: sid, sid|machine:<node>, sid|mission. Minion wire_ui_minion.ts createMinionChat.ask: <chat>, and <chat>|explore for explore requests, whose agent turns run in exploreAgentSession <chat>~explore (the chat id still names the exploring for isExploring/exploreStops). Why: with the explore turn in the chat's own runtime session, every question during a 15-30 min explore waited for it.
- A wait for another agent's long run (minion explore behind explore; overlord machine or Mission agent) says so at once in the chat: waitingLine via the queue's onWait. /stop and a typed stop drop what waits for every agent of the chat (ChatQueue.dropChat); minion stopNow also cancels the <chat>~explore turn.
- The owner's line enters the server history when its turn starts (askInner ownerLine / assist runNow); turnError keeps the error code (409, never 500); wall_s + WALL_GRACE_MS always ends a turn (loop.ts runTurn); sameCallEarlier skips repeated look-only calls, never acts.
- Both chat panels send while answers run: mission/static/assist-panel.mjs submitPrompt (assistInflight / inflightOwners; minion page and overlord Agent Chat) and the add-on's own code, browser-ext sidepanel.ts with sidepanel_api.ts createOpenQuestions. A question behind an open one is drawn "waiting" and sorts last (sortMessages / sortChat), each answer is inserted under its own question, the next question gets at = answer time + 1 ms, a 409 marks the line "not sent: too many waiting". The box clears at send so a late answer never wipes what the owner types.

## Tried and ruled out
- Keying the minion queue only by the chat session: an explore held the chat for up to 30 min with only "Thinking...".
- Fixing only the server: the panel's R58 `sending` gate kept the second question in the box.

## Watch out
- The add-on side panel does NOT use mountAssist; a chat change in assist-panel.mjs needs its twin in browser-ext sidepanel.ts / sidepanel_api.ts.
- static/*.test.mjs run only through a src/**/*.test.ts entry that imports them (assist-panel-r181.static.test.ts).
- A new long-running path in its own agent session needs its own queue key, or questions wait behind it.
