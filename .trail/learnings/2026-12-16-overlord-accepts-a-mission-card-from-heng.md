---
title: "Overlord accepts a mission card from its own task_result, decided by queue state"
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_7f5858de
cost: { minutes: 1, tokens: 2658 }
id: l-6e261170
scope: repo
status: active
src: agent
---

## Decided
- The card report rides the overlord's OWN task_result review event: aux-node/src/fleet.ts wraps the queue passed to consumeTaskEvent with mission/src/card/accept.ts cardReportQueue (both paths: the minion bus subscribe and the main machine's selfSender). consume.ts keeps dropping unknown fields; the wrapper adds report only to task_result.
- mission/src/card/accept.ts: acceptCard (pure decision), CardLane (overlord review lane), CardBook (from_cards + return notes for send time). aux-node/src/missions.ts feeds CardLane.apply with own-ledger events only (imported task_* stay skipped) and calls settle() after the own-ledger loop of every poll.
- A review is decided only while the queue says the task is in review AND that run is its last run (store.runs order), so a replayed review never acts twice. Accept = task_result accepted {result} then done; return = task_result returned {notes} then task_assigned op assign; block = task_blocked gate_unmet; ask = a mission_msg with fixed msg_id card-ask:<task_id>:<run_id>, so a replay after a restart sees it was asked. tries = runs of the task that ended with outcome review.
- from_cards and owner notes are filled in fleet/src/dispatch/send.ts bodyFor (fleet.ts passes CardBook.bodyFor(taskStore)); the queue's stored body is never rewritten. CardBook is the module singleton overlordCardBook in aux-node/src/fleet.ts (fleet and missions services share one process; ctx.cardBook overrides it). The lane writes the book BEFORE recording done/assign, because done promotes the children and the dispatcher may send them before the next ledger read.
- On start missions.ts calls book.expect() before its first ledger read and primed() after it; in between bodyFor returns null for a card task (stays ready, skipped with BODY_WAIT_REASON, not logged). Tasks without a card are never held.
## Tried and ruled out
- Reading the report from the minion's replicated task_result: the main machine's own runner has no replicated copy, and the overlord's own review event may come before the minion's copy.
- Routing the owner's answer through MissionChat.answerWaiting: its waiting() only sees running/claimed tasks; a card waiting on the overlord is in review with no open run. missions.ts wraps chat.post instead: Retry / Accept (Skip) / bare Stop in that mission's chat (no to) answer CardLane.waiting.
## Watch out
- Agent Chat with the mission (overlord_chat.ts missionAct) does not reach the card question; only the mission chat POST does.
- The answer-kinds check in accept.ts copies runner/card_loop.ts KIND_OK (not exported there); keep the two in step or export one.
- Node runs these .ts files by type stripping: no TS parameter properties (constructor(private x)) in aux code.
