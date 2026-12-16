---
title: Card questions reach the mission chat as approvals and are answered by steer words
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_9ae0d5fa
cost: { minutes: 7, tokens: 180675 }
id: l-8c4ba6de
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/card_mirror.test.ts
  - aux/packages/mission/src/assist/r194_no_cross_talk.test.ts
  - aux/packages/aux-node/src/fleet.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/runner/card_loop.ts
  - aux/packages/mission/src/runner/run_lifecycle.ts
  - aux/packages/mission/static/chat-cards.mjs
  - aux/packages/mission/src/runner/run.ts
---

## Decided
A mission card's ask (runner/card_loop.ts askCard) is only a task.progress line with `ask`; it is neither a run approval nor a pane notice, so it never reached chatApprovals.subscribe. cardAskReporter (mission/src/assist/approvals.ts) turns those lines into notices with mission_id (R194 scopes on approval.mission_id). On a minion it is fed by workNoteSender, because missions.ts builds the mission runner's own sender from that function; on the main machine's own runner it is fed by selfSender (both in aux-node/src/fleet.ts). A button click becomes the words askCard already reads, sent as task.steer (setCardAnswer), so card_loop.ts did not change.
## Tried and ruled out
The canvas approvals route: it decides a core approval, and a card ask has none. Request ids start with run: so the page posts them to the node's own /assist/approval. Sending to an offline minion: fleet.send could deliver the Approve late, so fleet.ts checks fleet.status first.
## Watch out
run.ts steer() takes a message of three words or fewer that contains stop or skip as that command, so Change words are wrapped (change this card to ..., My answer is: ...). Keep them wrapped. A question is closed for the chat when a task.progress starts with 'Card N ' but not 'Card N of', or on task.result / task.blocked: a new card line format must keep that. CARD_ASK_LIMIT_MS (30 min) must follow DEFAULT_PAUSE_WAIT_MS in run_lifecycle.ts.
Not done: the gate question (Retry / Accept / Stop after a failed rework) gets no buttons; it is still answered in words.
