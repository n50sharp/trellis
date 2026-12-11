---
title: R200 F1 assist timing log line
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_93b5369a
id: l-de4632fc
scope: repo
status: active
src: agent
---

Decided: emit one JSON info line (msg: assist timing) per turn in assist.ts ask() via deps.log (stderr -> trellis-aux.log), timing every lookup (inCodeMachine, currentSessionId, codedAnswer, work.open, load/save, context, missionMachine, mainNode, readPane, browserTabs, loadUsage, missionBrief, machines, machinesBlockFor, browserStatus, runTurn). Ruled out: changing wire_ui_overlord.ts or RunTurnFn signature (unowned); instead wire_turns.ts overlordRunTurn records agent_list_ms, first_event_ms, and loop.ts finalizeTurn timing (pre_ms, recall_ms, model_ms, tools_ms, ledger_ms, agent_total_ms) via recordTurnTiming(session_id) in assist.ts. Watch out: loop.ts turn_end bus event and turn.run RPC response both carry timing so api.ts relays whichever arrives first; never log owner text or secrets.
