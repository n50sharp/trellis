---
title: "Memory lookup uses the owner's own words and is dropped after 800 ms"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_1c7a40e6
cost: { minutes: 12, tokens: 142081 }
id: l-4bfd4a2a
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/recall_text_r200.test.ts
  - aux/packages/aux-node/src/wire_turns_r200.test.ts
  - aux/packages/mission/src/assist/assist_recall_r200.test.ts
---

## Decided
Chat turns carry the owner's own text as recall_text; recall and the trivial-message skip use it, because the wrapped prompt (~5k chars of rules) meant 'OK' never skipped recall. Recall starts while user_msg is written and is cut at 800 ms (it took 7 s on a first message); a slow one is skipped with the 'memory.recall unavailable' notice. No recall_text means the old behaviour.
In the code: recallTextOf + RECALL_LIMIT_MS in agent-runtime/src/recall_query.ts, startRecall in loop.ts, withRecallText/recallTextFor in mission/src/assist/assist.ts, createAuxTurns.turn in aux-node/src/wire_turns.ts.

## Tried and ruled out
Passing recall_text only through the runTurn options does not work live: the adapter in aux-node/src/wire_ui_overlord.ts forwards just prompt and session id, so assist.ts also holds the words per session while the turn runs (same shape as recordTurnTiming). Putting a marker inside the prompt text was rejected: it would land in the ledger and the model prompt.

## Watch out
chat.send in aux-node/src/api.ts rebuilds turn.run params field by field (chatTurnParams). Until it forwards recall_text (that file was outside this card), the live chat only gets the 800 ms limit, not the owner's-words lookup or the 'OK' skip. Remote machines never get recall_text: it does not cross the fleet agent_turn request; the main machine's own agent (n-local) does.
