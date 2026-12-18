---
title: "A changed agent model restarts the idle agent at its next start; Welcome shows the agent files' model"
author: Heng
date: 2026-12-18
branch: sf/trellis-harness/t_f4518139
cost: { minutes: 1, tokens: 4127 }
id: l-16b98164
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/mission/src/welcome/welcome.ts
---

## Decided
- An agent process keeps the model it got in its bus.hello answer until it stops (proven by mr0, docs/v1.3.2/mr0-model-reload.md). So AgentManager.startAgent (aux-node agents.ts:469) now compares the model in agents/<agent>.toml with ActiveAgentEntry.helloModel (agents.ts:127, set from awaitBusHello's resolve value). When they differ and switchesModel (agents.ts:518) says the process is free, it marks the entry stopping, sends proc.signal stop and starts a fresh process inside the same `starting` task, so two starts at once make one new process. This covers a Welcome save and a hand edit alike (owner option A, 18 Dec).
- switchesModel keeps the old process (and its old model) while a turn (turn.run, turn.btw, context.handover) or an exec_approval.watch is in flight, while a start is in progress, while the agent is paused, and always for the background agent. The first startAgent after the turn or approval ends does the switch. Tests: agents.test.ts "mr1: ..." and model_reload.test.ts.
- Welcome (mission welcome.ts) view() takes the model from the agent files (fileModel, welcome.ts:155: first of `agents` with a model, overlord first), the provider from that model's models.toml section (egress_profile, else provider), else from the preset listing it (providerOf, welcome.ts:169).

## Tried and ruled out
- welcome.json keeping only name, by and setup flags (the card's wording): not done. welcome.json still gets provider/model on save, used only when no agent file holds a model (a minion node with no overlord/assistant file; minionui/ui.ts SetupRecord also types provider/model), and the mr0 save test reads saved.model and had to keep passing.
- Welcome's save asking the manager to restart (option B): misses hand edits.
- wire_services.ts: not needed; the stale model lives in AgentManager.

## Watch out
- Only `model` is compared. A change of fallback, lanes, rules or other profile fields still needs a stop (idle stop or aux restart) to reach a running agent.
- The background agent never switches model by this path (its jobs are not counted as turns, so a stop could cut one).
- Like the M6 idle stop, a caller that got a launch id from startAgent and has not yet called turn.run can lose that process to another caller's model switch in between; getRunningEntry then returns null or the new process.
- The planner (overlord-plan.toml) is still not set by Welcome (wire_ui_overlord.ts:409); unchanged here.
