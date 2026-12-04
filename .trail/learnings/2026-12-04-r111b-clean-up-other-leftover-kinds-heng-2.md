---
title: "R111b clean-up: other leftover kinds bound through cleanup_hook stores (touches fixed, chat limit 40 min)"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_dd684d16
cost: { minutes: 7, tokens: 2572 }
id: l-ac8ce06b
scope: repo
status: active
replaces: l-c92b0b67
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/aux-node/src/cleanup_stores_wiring.test.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/missions.ts
---

Decided: the finder already had canvas_slot, minion_pane_row, explore/watch_session, approval, chat_working; this card only binds real stores. Stores that live inside a wire register themselves in aux-node/src/cleanup_hook.ts (setCleanupStore canvas/sessions/chats: wire_ui_overlord.ts 'canvas-state' mount, wire_learn.ts wireLearn, wire_ui_overlord.ts assist wrapper) and missions.ts bindCleanup reads them lazily at list time, so wire start order does not matter and a node without a store lists nothing. Slots and pane rows are judged on the machine they belong to (bindCleanup judge + overlord liveOf = remote.livePanes; null = machine did not answer, never judged; PaneRef.pane_live in cleanup/types.ts). Clearing a slot forgets the choice (CanvasState.clearSlot) so the page picks a default; the minion page canvas (canvasstate/minion.ts clear) is judged on its own panes. Approvals: ChatApprovals.open() lists pending ones; ended = pane gone (own or minion's list) or run approval of a finished mission; cleared with cancel(). Sessions: ended = pane gone or past endsAt + 60 s grace (SESSION_GRACE_MS), ended with save:false. Chats: assist.ts is outside owns and keeps its inflight flag private, so wire_ui_overlord.ts wraps assist.ask/working to track turns per session with tokens and a cleared set; stuck = working longer than ctx.chatTurnLimitMs (default 30 min) because no turn can be seen from outside; clearing only hides the flag, a late answer still lands. Ruled out: editing assist.ts or the canvas cache (canvas/src/server/cache.ts closes rows itself on pane_closed). Watch out: ChatApprovals.open is optional so agent_control.ts's object literal still type-checks; real wireLearn sessions are tested through a fake store only (needs a real browser); Obsidian codemap note for the apps lives outside the worktree and was not updated here.
Watch out: the stuck-chat limit defaults to 40 min (missions.ts turnLimit), above the explore chat wait of explore max 30 + 5 min.
