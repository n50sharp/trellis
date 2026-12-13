---
title: "Assist's JSON readers, prompts, chat files and machine names now sit in their own files; the per-turn side channels could not go yet"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_b685fc0e
cost: { minutes: 13, tokens: 160292 }
id: l-1c3cdc66
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/assist/partial_json.test.ts
  - aux/packages/mission/src/assist/partial_json.ts
  - aux/packages/mission/src/assist/assist.ts
---

Decided (v1.2.0 N23): assist.ts keeps the turn logic; machines.ts (friendlyMachineName, findMachine, namedMachines), prompts.ts (SYSTEM, SHAPE, assistPrompt, followUpPrompt, handoffPrompt, retryPrompt), partial_json.ts (balancedEnd, jsonObjects, extractJson, readPartialReply) and chat_files.ts (KEEP, fileStore, readAssistChatsSync, moveLegacyAssistHistory, setAssistWriteOptionsForTest) were moved out unchanged. assist.ts re-exports every moved name, because many tests and aux-node/src/missions.ts import them from assist.ts. plan/turn.ts lost its own brace scanner (balancedObject): its extractJson now walks partial_json.ts jsonObjects(). The two extractJson functions stay separate on purpose: the helper reads only the FIRST code fence and wants a string say; the planner reads EVERY fence and then the whole text, and prefers an object with steps. partial_json.test.ts pins both. Ruled out: step 2 (handing recall_text, onEvent and onTiming through AssistRunTurn so the maps recentTurnTimings, recallTexts and replySinks can go). aux-node/src/wire_ui_overlord.ts:840 wraps runTurn and passes only session_id on to overlordRunTurn. machineTurn(node, text, session) reaches the local minion through fleet without options too, so wire_turns.ts createAuxTurns.turn still has to read recallTextFor. assist.test.ts, assist_stream_r200.test.ts, api.test.ts and aux-node wire_turns_r200.test.ts call withRecallText, recallTextFor, replyPieceSinkFor and recordTurnTiming directly. A card that owns those files has to widen the wrapper and machineTurn first; only then can the maps go. Watch out: chat_files.ts exports 'let assistWriteOpts', a live ESM binding that createAssist reads for assist-sessions.json and usage writes; setAssistWriteOptionsForTest changes it for both files. prompts.ts carries the existing relative import of aux-node/src/agent_profiles.ts (PANE_HELP, HANDOFF_HELP); mission has no @trellis/aux-node dependency.
