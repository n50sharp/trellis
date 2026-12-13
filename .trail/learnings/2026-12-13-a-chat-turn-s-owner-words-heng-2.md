---
title: "A chat turn's owner words, reply pieces and timing travel with the turn call; all three global maps are gone"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_b685fc0e
cost: { minutes: 6, tokens: 60279 }
id: l-407dbdd9
scope: repo
status: active
replaces: l-8294aa6e
src: agent
touches:
  - aux/packages/mission/src/assist/assist_stream_r200.test.ts
---

Decided (v1.2.0 N23): AssistRunTurn takes AssistTurnOptions {session_id, profile, recall_text?, onEvent?, onTiming?} (assist.ts). The wireUiOverlord adapter (aux-node/src/wire_ui_overlord.ts, AssistDeps.runTurn) spreads them into the RunTurnFn request; plan/turn.ts TurnRequest gained session_id, recall_text, onEvent, onTiming and holds TurnTimingReport. overlordRunTurn (aux-node/src/wire_turns.ts) sends req.recall_text, joins req.onEvent with the session observers (replyOnEvent) and calls req.onTiming; createAuxTurns.turn sends only opts.recall_text. AssistDeps.machineTurn got a 4th argument, recall_text; createAgentTurnRouter (agent_chat_route.ts) hands it to the main machine's own turn (local -> runTurn) and never puts it in the fleet agent_turn request. Gone: recentTurnTimings/recordTurnTiming/takeTurnTiming, recallTexts/withRecallText/recallTextFor, and (review cycle 2) replySinks/withReplySink/replyPieceSinkFor: the streaming run() in createAssist passes replySink() only as opts.onEvent. assist_stream_r200.test.ts stubModel now keeps each call's opts.onEvent and sinkOf(call) reads it; it asserts assist.ts exports no replyPieceSinkFor and that an action-asking pane turn gets no onEvent at all. Late pieces after a turn ends are dropped by replySink's own check (partials.get(sid) !== p), so no cleanup is needed. Earlier in N23, machines.ts, prompts.ts, partial_json.ts and chat_files.ts were moved out of assist.ts unchanged (assist.ts re-exports them; the helper and planner extractJson stay two functions on purpose, partial_json.test.ts pins both). Ruled out: assist.ts under 1,300 lines (orchestrator waived it): createAssist alone is about 1,060 lines; assist.ts is 1,715 now (base 2,180); reaching it means splitting ask() into a Turn object (v1.3). Watch out: the minion's own fleet route (minionAgentsPort, fleet.ts chatTurn) no longer gets recall_text from a held map; the overlord reaches its own machine through isSelf -> local, which carries it. A remote machine still gets no recall_text (the agent_turn request is unchanged on purpose). A test that wants a turn's reply pieces must capture opts.onEvent from its runTurn stub; there is no lookup by session any more.
