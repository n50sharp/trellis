---
title: "Chat memory lookup uses the owner's own words end to end, capped at 800 ms"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_1c7a40e6
cost: { minutes: 13, tokens: 30460 }
id: l-276d3cdc
scope: repo
status: active
replaces: l-4bfd4a2a
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns_r200.test.ts
  - ".sf/result.json"
  - schema/v1/aux-api.json
---

## Decided
Chat turns carry the owner's own text as recall_text; recall and the trivial-message skip use it, because the wrapped prompt (~5k chars of rules) meant 'OK' never skipped recall. Recall starts while user_msg is written and is cut at 800 ms (it took 7 s on a first message); a slow one is skipped with the 'memory.recall unavailable' notice. No recall_text means the old behaviour. chat.send forwards the field to turn.run.
In the code: recallTextOf + RECALL_LIMIT_MS in agent-runtime/src/recall_query.ts, startRecall in loop.ts, withRecallText/recallTextFor in mission/src/assist/assist.ts, createAuxTurns.turn in aux-node/src/wire_turns.ts, chatTurnParams in aux-node/src/api.ts, schema/v1/aux-api.json (edited by hand, nothing generates it).

## Tried and ruled out
Passing recall_text only through the runTurn options does not work live: the adapter in aux-node/src/wire_ui_overlord.ts forwards just prompt and session id, so assist.ts also holds the words per session while the turn runs (same shape as recordTurnTiming). Putting a marker inside the prompt text was rejected: it would land in the ledger and the model prompt.

## Watch out
chatTurnParams in aux-node/src/api.ts rebuilds turn.run params field by field, so any new chat.send field is silently dropped until it is added there; a test with a hand-made rpc will not catch that, use the real server (timing C in aux-node/src/wire_turns_r200.test.ts). Still out of scope: remote machines (the fleet agent_turn request has no recall_text) and a machine's own chat page; both only get the 800 ms limit. The main machine's own agent (n-local) is covered.
