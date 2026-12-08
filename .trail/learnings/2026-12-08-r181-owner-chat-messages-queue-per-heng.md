---
title: "R181: owner chat messages queue per agent session; the wall cap always ends a turn"
author: Heng
date: 2026-12-08
branch: v1020-r181
cost: { minutes: 120 }
id: l-0e77ecd7
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/src/assist/turn_queue.ts#createChatQueue"
  - "aux/packages/mission/src/assist/assist.ts#createAssist"
  - "aux/packages/aux-node/src/wire_ui_minion.ts#createMinionChat"
  - "aux/packages/aux-node/src/wire_turns.ts#turnError"
  - "aux/packages/agent-runtime/src/loop.ts#runTurn"
  - "aux/packages/agent-runtime/src/loop.ts#sameCallEarlier"
---

Decided: the agent runtime keeps refusing a second turn in a busy session (loop.ts runTurn E_CONFLICT); the chats queue instead. turn_queue.ts createChatQueue is a per-key FIFO (one runs, up to MAX_WAITING=8 wait, more is ChatQueueFull E_CONFLICT -> 409). Taken from Hermes gateway/run_busy.py _queue_or_replace_pending_event + run_inbound.py _hm_handle_running_session_message: a busy session queues each follow-up as its own turn in arrival order (never merged or overwritten), the pending queue is capped, and a stop is never queued: it reaches the running turn at once and drops what waits (ChatDropped). Minion chat (wire_ui_minion.ts createMinionChat.ask) keys the queue by its session; overlord Agent Chat (assist.ts ask) keys it by the agent the message goes to (sid = helper, sid|machine:<node>, sid|mission), so a helper question never waits behind a machine's 15-min explore. The owner's line goes into the history when its turn starts (askInner ownerLine / assist runNow), never at send time, so each answer sits under its own question; the page panel (assist-panel.mjs) re-sorts when the server's at for its local line arrives. A bare stop typed while busy runs as /stop (cancel + drop waiting; overlord also ends the mission per R155). wire_turns.ts turnError keeps the runtime error code (it used to become a plain Error -> page 500 E_INTERNAL); assist/api.ts STATUS now maps E_CONFLICT to 409. Runtime: runTurn races its work against wall_s + wallGraceMs (WALL_GRACE_MS 30 s); on that hard stop it finalizes (cap notice + turn_end) without the hung call and drops the session entry so the next turn gets a fresh pi Agent rebuilt from the ledger (the old Agent still holds the hung prompt; pi runs one at a time); follow-ups carry over via carriedFollowUps. executeWithRetryAndFallback checks capHit/cancelled before every new model call (a cap that fired between calls used to let a retry or fallback start a fresh, un-aborted call). beforeToolCall answers a second identical LOOK-ONLY call in one reply (sameCallEarlier: pane_snapshot, read_file...) without running it; acts are never folded (two identical clicks may be meant). Watch out: a message sent to the minion chat while it explores waits until the explore ends or the owner says stop; anything new in the chats that awaits an agent turn must go through the queue, or it brings the 'turn already running' refusal back.
