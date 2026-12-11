---
title: "The chat reply streams through a side channel, only for turns that cannot end in a step"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_6f369b9f
cost: { minutes: 20, tokens: 176581 }
id: l-baeb18a6
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns_r200.test.ts
  - aux/packages/mission/src/assist/api.test.ts
  - aux/packages/mission/src/assist/assist_stream_r200.test.ts
  - aux/packages/aux-node/src/wire_turns.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/api.ts
  - aux/packages/mission/src/assist/evidence.ts
---

## Decided
- The agent's text pieces reach assist.ts through replyPieceSinkFor(runtime session), set only around the chat helper's own model call; wire_turns.ts replyOnEvent adds it to the turn's onEvent. A side channel (like recallTextFor) because the runTurn closure in wire_ui_overlord.ts passes only the prompt and the session on.
- The page polls GET /mission/api/assist/partial?session_id=&since= (api.ts). {active, seq, msg_id, say}: say is the whole text so far and is left out when seq is not newer than since; idle is {active:false,seq:0,say:''}. seq is one counter for all turns so an old since never hides a new reply.
- A turn that can act (open pane or a known machine) AND whose owner words ask for an action (evidence.ts asksForAction) or name a machine never streams. Follow-up calls of pane_act / take_work loops never stream.
- A tool call or a new assistant message clears the text (Hermes gateway/stream_consumer.py starts a new segment there too).

## Tried and ruled out
- Holding the words back until the whole JSON shows no pane_act: say comes first in the JSON, so that is no streaming at all.
- Never streaming whenever a pane is open: the Operation page nearly always has one, so the owner would gain nothing.
- pi-ai parseStreamingJson: @trellis/mission does not depend on pi-ai and the card forbids new dependencies; readPartialReply is a small scanner instead.

## Watch out
- If the model adds a step to a plain question, its first words show until the pane_act / take_work object starts, then the partial goes inactive. The page must drop the live bubble on active:false and use the POST answer.
- active:false can arrive a moment before the POST answer does.
- partial say has no name prefix, no Checked line, no evidence note; those come only with the final answer.
- Talk to a machine's agent, the Mission agent and the minion's own chat page do not stream.
