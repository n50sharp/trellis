---
title: "Modes gate on the working machine: Apprentice per step, Operator once per run, Supervisor never"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_0cc385d0
cost: { minutes: 1, tokens: 2165 }
id: l-710b315f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/trust/run_approvals.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/mission/src/plan/work.ts
---

## Decided
- R197 (Cheng 10 Dec): ONE gate in the mission runner reads the mode before EVERY step (MissionRunner #modeOf in mission/src/runner/run.ts: runApprovals.modeOf(mission) first, the mode stamped on the task body second), so a mode change applies from the next step.
- Apprentice: #askStep asks Approve / Change / Skip / Stop before every planned step (#runSteps). Change runs the owner's text by the agent (way_hint "agent", the old skill/command dropped, done_when kept) and every result / step_try of that step carries edited_by "owner" + edited_from (editOf). A task with no planned steps (one agent turn) asks once at its start (#askOwner, kind "start").
- Operator: #askOwner once per run at the start (not for a clean-up task). Failed steps still ask Retry / Skip / Stop.
- Supervisor: no ask on the machine. A failed step gets the existing one extra try ("trying a different way once") and then the run stops blocked step_unconfirmed with a report line; #pause also returns at once in Supervisor (watch questions).
- Asks are per RUN: D48's #approved / #asking per-mission cache is deleted (it let run 15's successor run unasked). modeChanged() is kept as a no-op for aux-node missions.ts.
- trust/run_approvals.ts rows carry kind (start|step), choices, mode, step, steps, step_text, edited_text; RunDecision adds "edit" (needs text) and "skip"; a start ask refuses both. assist/approvals.ts maps chat "change" (note = new text) -> "edit" and "skip" for a step ask only.
- #halt cancels the task's pending run approval (Stop while a step waits for its approval ends the run).
- plan/work.ts now stamps the mode on the clean-up tasks it sends to the other machines too.

## Tried and ruled out
- Re-using Hermes approval/gate.py (once/session/always/deny: a session approval is exactly the per-mission cache R197 removes) or acp_adapter/edit_approval.py (file diffs). Kheira's own run_approvals is the gate.
- Synthesising per-step specs for chat work with steps but no steps_meta: left out (a single agent turn asks once at start); only steps_meta bodies go step by step.

## Watch out
- Default mode is Operator (aux-node config.ts), so every node test that runs a mission through the runner now meets ONE start ask on the working machine. Tests that pinned the old behaviour (run.test.ts D48 cache and "operator: no approval", r112c_approval.test.ts "plan_approved runs without asking", plan/resume.test.ts real-runner tests, aux-node missions_r145_self_steps / missions_r158b_journal_ends / missions_v1012_stop_names) must answer that ask or run in Supervisor.
- The "Waiting for the owner's approval" prefix of the ask lines is read by aux-node missions.ts approvalOf: keep it.
- MODE_RULES texts (trust/modes.ts) still say Operator needs no approval on a minion; they are pinned by minionui/ui.test.ts and static/mode.test.mjs (UI card D17). The minion page fallback route (minionui/ui.ts) and the mission chat route (chat/api.ts) still take only approve/deny for run asks.
