---
title: "A chat turn's owner words, reply pieces and timing travel with the turn call, not in global maps"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_b685fc0e
cost: { minutes: 19, tokens: 220552 }
id: l-8294aa6e
scope: repo
status: active
replaces: l-1c3cdc66
src: agent
touches:
  - aux/packages/aux-node/src/wire_turns_r200.test.ts
  - aux/packages/mission/src/assist/api.test.ts
  - aux/packages/mission/src/assist/assist.test.ts
  - aux/packages/mission/src/assist/assist.ts
  - aux/packages/mission/src/assist/chat_files.ts
  - aux/packages/mission/src/assist/machines.ts
  - aux/packages/mission/src/assist/partial_json.ts
  - aux/packages/mission/src/assist/prompts.ts
  - aux/packages/mission/src/plan/turn.ts
  - aux/packages/mission/src/assist/partial_json.test.ts
---

Decided (v1.2.0 N23): AssistRunTurn takes AssistTurnOptions {session_id, profile, recall_text?, onEvent?, onTiming?} (assist.ts). The wireUiOverlord adapter (aux-node/src/wire_ui_overlord.ts, AssistDeps.runTurn) spreads them into the RunTurnFn request; plan/turn.ts TurnRequest gained session_id, recall_text, onEvent, onTiming and now holds TurnTimingReport. overlordRunTurn (aux-node/src/wire_turns.ts) sends req.recall_text, joins req.onEvent with the session observers (replyOnEvent) and calls req.onTiming; createAuxTurns.turn sends only opts.recall_text. AssistDeps.machineTurn got a 4th argument, recall_text; createAgentTurnRouter (agent_chat_route.ts) hands it to the main machine's own turn (local -> runTurn) and never puts it in the fleet agent_turn request. Gone: recentTurnTimings/recordTurnTiming/takeTurnTiming and recallTexts/withRecallText/recallTextFor. Earlier in N23, machines.ts, prompts.ts, partial_json.ts and chat_files.ts were moved out of assist.ts unchanged (assist.ts re-exports them; the helper and planner extractJson stay two functions on purpose, partial_json.test.ts pins both). Ruled out: removing replySinks/replyPieceSinkFor in this card: assist_stream_r200.test.ts (not owned by N23) feeds reply pieces by session through replyPieceSinkFor, so the map stays only for it; nothing in production reads it any more (wire_turns uses req.onEvent). Next card: change that test's stubModel to keep opts.onEvent, then delete replySinks, withReplySink and replyPieceSinkFor. Ruled out: assist.ts under 1,300 lines: createAssist alone is about 1,060 lines; it is 1,731 now; reaching the target means splitting ask() (v1.3). Watch out: the minion's own fleet route (minionAgentsPort, fleet.ts chatTurn) no longer gets recall_text from a held map; the overlord reaches its own machine through isSelf -> local, which carries it. A remote machine still gets no recall_text (the agent_turn request is unchanged on purpose).
