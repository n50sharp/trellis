---
title: Asking before exploring sent from another machine must be decided where the chat request enters
author: Heng
date: 2026-12-14
branch: sf/trellis-harness/t_32f73c59
cost: { minutes: 1, tokens: 3948 }
id: l-87bc0202
scope: repo
status: active
src: agent
---

## Decided
The rule (an owner request typed on this machine is the approval; one sent from another machine asks first) cannot be built inside the learn wiring alone. The origin has to be set where each chat request enters and passed down to startWatchOnce (learn_agent_watch.ts), which does not look at who asked.

## Tried and ruled out
- Reading the origin from the message text: assist.ts sends an explore request with no 'Owner:' work note, and adds the [canvas-pane:] line only when the canvas shows a pane of that machine, so a remote request is often the bare words.
- Reading it from session_id or agent strings in createExploreChat (explore_chat.ts): the overlord's own chat and the overlord-to-minion link both use chat:<sid>:<node>; that would be a guess.
- Carrying it from wire_learn.ts alone: the three chat callers all share nodeExploreSession().

## Watch out
- In the code: the callers to mark are overlordExploreChat (wire_ui_overlord.ts, typed here), the minion page chat (wire_ui_minion.ts, typed here) and exploringTurn (wire_ui_minion.ts, from the link); the start() of createExplorePort (learn_explore_port.ts) has to pass the fact on.
- Many wire_learn* and wire_explore_hosts_r152 tests in aux-node start exploring with no origin and expect no card (13 tests in wire_learn.test.ts and 1 in wire_learn_sweep.test.ts do it through the agent's app_learn call), so a change to the rule has to update them.
- Not decided: an agent's app_learn start made while the owner is chatting on this machine.
