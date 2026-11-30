---
title: "Chat helper hand-off: main machine result read from the ledger; no 'no action' note after a hand-off"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_0787a336
cost: { minutes: 7, tokens: 84473 }
id: l-c3e86142
scope: repo
status: active
replaces: l-27a85894
src: agent
---

Rework of the D38/D39 learning. Decided: (1) a hand-off to the overlord's OWN node never arrives through port.subscribe (fleet.ts selfSender loops its task.result back into the task queue), so wire_ui_overlord.ts work.take() registers such a task in selfTasks and pollSelf() reads ledger.read kinds task_result/task_blocked from the ledger.head seq taken before takeWork, then feeds taskEnded() like a subscribed event; poll interval deps.work.selfPollMs (default 1500), stops when no self hand-off waits. This replaces the earlier 'waits the full 10 minutes' watch-out. (2) assist.ts answer(): evidenceNote() only sees pane steps, so after a successful hand-off with no pane step the note 'no action was run on the screen' contradicted the reply; it is now skipped when handed.some(ok) and no pane step ran. Ruled out: editing fleet.ts/missions.ts to expose a local result hook (not owned by this card; the ledger already has the event). Everything else in the replaced note still holds: missionBrief in operate context, handOff/MAX_HANDOFFS, full answers posted as '<machine>: ...', PLAIN_REPLY in assist/runner/work prompts and withPlainRule on machine turns. Watch out: planner messages (plan/turn.ts) still lack the plain-reply rule.
