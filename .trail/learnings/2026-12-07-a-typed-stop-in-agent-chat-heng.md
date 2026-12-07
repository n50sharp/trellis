---
title: "A typed stop in Agent Chat ends that chat's exploring and posts one line"
author: Heng
date: 2026-12-07
branch: sf/trellis-harness/t_f0c00ad9
cost: { minutes: 1, tokens: 2144 }
id: l-5875d8a9
scope: repo
status: active
src: agent
---

Decided: chat text reaches learn/explore_stop.ts through mission/src/assist/explore_chat_stop.ts (createChatExploreStops, isExploreStop, stopExploringTurn). Each chat tracks the explore requests it started (begin(chat, key), key = the exploring turn session: chat:<sid>:<node> on the overlord, the page sessionId on a minion). A bare stop / stop it / stop exploring while one runs marks it stopped, calls stopExploring for a run in this process ('here') or forwards the bare text to the machine for a run on another node ('there', via machineTurn; the minion's exploringTurn in wire_ui_minion.ts answers it with stopExploringTurn), then waits up to 20 s for the session's own closing line (stoppedLine) and posts that as the ONE reply; the explore request's own answer is not posted (assist.ts answerTo returns early on run.stopped(); createMinionChat skips its push). The check sits in assist.ts ask() before the E_UNAVAILABLE throw and before the watch-job STOP_RE route, so it wins only while exploring runs. Turn cancel: createExploreChat calls deps.cancel on a stop, so wire_ui_overlord.ts passes deps.control.cancel (session = mission_id minus 'assist:', wire_turns.ts) and createMinionChat passes turns().cancel(agent, sid). Reuse: Hermes gateway/session_controls.py _typed_voice_stop (a bare stop phrase typed while a mode is on in that chat ends it and reaches no agent; anything else is admitted untouched). pi: nothing fits (its abort is per agent turn, there is no chat-level mode). Ruled out: a key-prefix scan in explore_stop.ts (the chat already knows its own key); calling control.cancel from assist.ts as well (double cancel, explore_chat.ts does it). Watch out: a 'here' run counts only once isExploring(key) is true, so a stop typed while the approval card is open goes the ordinary way. The minion's remote-turn cancel uses UiMinionDeps.chatCancel, which fleet.ts must pass (ctx.agents.cancelTurn); without it a forwarded stop ends the session (nothing more pressed or saved) while the minion's agent turn runs to its own end. The explore_stop registry is module-global: an overlord and an n-local minion in one process share it, which is why stopExploring(key) covers both on Ryzen.
