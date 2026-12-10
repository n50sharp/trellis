---
title: R197 modes probe findings (D15)
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_41b36355
id: l-51952073
scope: repo
status: active
src: agent
---

Decided: probe real MissionRunner + TaskRunner in aux/packages/mission/src/runner/r197_modes_probe.test.ts for advisor (Apprentice), operator, and supervisor across plan_approved=true and chat_work=true 3-step plans, plus unconfirmed step in supervisor. Observed: (1) #openRun (run.ts:519-526) only calls #approval when needsRunApproval(mode) (advisor only) AND (!planApproved || taskNeedsStepApproval(body)), so Apprentice skips asking after plan_approved=true; (2) #approval (run.ts:599-608) caches this.#approved.get(mission_id)===mode, asking at most once per mission even on chat_work; (3) runApprovals (run_approvals.ts:11) only supports approve|deny, no step edit; (4) Operator asks 0 times on working machine (only overlord plan card, skipped by chat_work); (5) Supervisor asks 0 times at start but #runMission still calls #pause (Retry/Skip/Stop) on unconfirmed step. Watch out: D16 must remove mission-level #approved cache and gate all 3 modes per R197.
