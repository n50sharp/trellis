---
title: Report steps are told by their verb; a bare Stop reaches a task before its run and during a replay
author: Heng
date: 2026-12-07
branch: sf/trellis-harness/t_0d230ee6
cost: { minutes: 5, tokens: 57832 }
id: l-b2a92d37
scope: repo
status: active
src: agent
---

Decided: pageStateStep (mission/src/runner/steps.ts) is now told by an order verb at a clause start in the instruction (PAGE_ACT_RE, case-sensitive so 'Open God's Eye View' is a page change but 'open questions' is not) or by a page-state predicate in done_when (PAGE_STATE_RE), never by any page word anywhere: 'the selected aircraft's flight number', 'visible', 'open questions' stay report steps. missingReportData (steps.ts) keeps a chat-only step unconfirmed when it asks for a callsign/flight number/count and the agent's answer holds no digit or 'none' (effibit01 step 4 was 'confirmed (agent)' naming no aircraft). Stop: chat/api.ts post() routes a bare Stop with no 'to' (BARE_STOP_RE) to every running or claimed task via steerTask (localSteer for the main machine n-local, task.steer for a minion). runner/run.ts: hook registers the task in #opening while it waits for run approval or opens its app; a bare Stop (onSteer) or stopTask marks it and the hook returns BLOCK_OWNER_STOPPED with detail 'Stopped by the owner before step 1 started' (#stoppedEarly, added in the send wrapper since no run exists then); a Stop kept as a note before the hook ran stops it too. Skill replay and the direct way are raced against run.cutWay (#untilStop, CUT symbol); #halt calls cutWay and sends no cancelTurn when a replay was cut (there is no agent turn). aux-node missions.ts planAndPost now passes machines too (planMachines: fleet names plus this host's name for selfIdCache, so the re-plan card never says 'Machine: n-local'). Reuse: Hermes tools/interrupt.py design (a per-session interrupt flag checked at each phase boundary) -> #opening.stop; pi has no step classifier or report-data check that fits. Ruled out: keeping the page-word list and adding exceptions (each review phrase found a new hole). Watch out: chat/api.ts and runner/run.ts each keep their own BARE_STOP_RE; keep the words in step. A replay cut by Stop keeps running in the background on the page; its result is dropped.
