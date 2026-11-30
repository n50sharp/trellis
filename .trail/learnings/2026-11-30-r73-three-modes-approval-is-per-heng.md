---
title: "R73 three modes: approval is per run, never per act"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_22cc58b3
cost: { minutes: 21, tokens: 292437 }
id: l-99c59b41
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/run_approvals.ts
  - aux/packages/mission/src/trust/modes_r73.test.ts
  - aux/packages/mission/src/trust/modes.ts
  - aux/packages/mission/src/trust/orders.ts
  - aux/packages/aux-node/src/wire_trust_minion.ts
  - aux/packages/aux-node/src/wire_trust_overlord.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/pane/src/controller/local_decisions.ts
  - aux/packages/pane/src/controller/act.ts
  - aux/packages/aux-node/src/agent_control.ts
---

Decided: Cheng's R73 definitions are run-level, so the per-act pane gate no longer confirms or drafts. wire_trust_minion.ts gate now returns allow for every act in every mode and only records mode / rule (mode_<m> or sop:<name>); the old modeDecision table in pane/src/controller/trust.ts (advisor draft, operator confirm, supervisor operator_fallback) is left unused because pane/ is not owned. Apprentice (ledger id 'advisor') asks per RUN: runner/run.ts hook awaits runApprovals (mission/src/trust/run_approvals.ts, a per-node singleton like setTrustProjector) before opening the app, on the machine that carries the task out; mode comes from the task body (fanout stamps it) else the mode wireTrustMinion learnt (runApprovals.modeOf). Minion page: GET /mission/api/minion/mode (read-only, no POST) and GET/POST .../minion/run-approvals/<id> in minionui/ui.ts; minion-operate.mjs paints a Mode pill + Approve/Deny box. Overlord: MissionChat.list merges runApprovals for tasks on the overlord's own machine (msg_id run:<n>, Approve/Deny, act() decides locally, never core approvals.decide); a minion's wait reaches the overlord chat as a task.progress line 'Waiting for the owner's approval on <node>...'. Run approvals never time out (ends on decide or cancelTask). Supervisor no longer gets default SOPs (modes.ts set()). The one approval in every mode is the Start press (missionStart). Tried and ruled out: reusing the core escalate/approvals broker for run approvals (the aux principal cannot decide on a minion, LocalDecisions lives in main.ts wiring I do not own). Watch out: fleet.test.ts and trust_wiring.test.ts (not in owns) asserted operator confirm / advisor mode_drafted and had to be changed to the new rule. recommend.ts / orders.ts / correlate.ts are now dead paths (nothing drafts or confirms) but kept. Chat 'Timed out' for pane approvals comes from assist/approvals.ts (120 s pane wait), not owned, still there. The hook waits inside TaskRunner.onTask with no timeout: if the fleet lease expires while the owner is away, check fleet/src/minion runner behaviour.
