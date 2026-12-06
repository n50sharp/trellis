---
title: "A live node's stuck step reads advice from its ledger"
author: Heng
date: 2026-12-06
branch: sf/trellis-harness/t_df7e72de
cost: { minutes: 21, tokens: 108091 }
id: l-cbdcd60f
scope: repo
status: active
src: agent
---

## Decided
D109e: nodeStepPort(ledger) in aux-node/src/wire_learn.ts now has advice(); missions.ts localMissionRunner passes its MissionsCorePort. recommendationLines reads mission_recommendation events of the mission since the step began, from ledgerRead AND ledgerReadImported (a minion's pane advice reaches the main machine only as imported events), by ts, newest 5, 300 chars each. Read only; stateless full read, since it runs only on a stuck step. This replaces the 'StepPort.advice has NO production wiring' warning of the D109b learning for the main machine.
## Tried and ruled out
trust/recommend.ts createRecommendations().project as the reader: it writes the module-wide 'shared' rec map as a side effect and needs a ChatContext; the raw events carry the same text. MissionChat: only exists on the overlord.
Reuse: missions.ts pollOnce's two-cursor ledger loop and recommend.ts's payload shape. Nothing fits in Hermes (agent/tool_guardrails.py bounds retries, already used by D109b) or pi.
## Watch out
A REMOTE minion still does not get the overlord's advisor lines (trust/correlate.ts appends them on the overlord's ledger; nothing replicates overlord -> minion). It sees only its own pane advisor lines plus words steered to the task. Closing that needs an overlord-to-minion delivery, not a read. A recommendation the owner dismissed is still given (the card asks for all posted lines).
