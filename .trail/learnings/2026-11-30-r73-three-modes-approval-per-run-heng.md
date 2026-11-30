---
title: "R73 three modes: approval per run, mode rides on every task body"
author: Heng
date: 2026-11-30
branch: sf/trellis-harness/t_22cc58b3
cost: { minutes: 1, tokens: 4739 }
id: l-18750321
scope: repo
status: active
replaces: l-99c59b41
src: agent
touches:
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/mission/src/plan/fanout.ts
  - aux/packages/mission/src/plan/work.ts
  - aux/packages/mission/src/runner/run.ts
  - aux/packages/mission/src/trust/run_approvals.ts
  - aux/packages/aux-node/src/wire_trust_minion.ts
  - aux/packages/mission/src/trust/modes.ts
---

Decided: Cheng's R73 definitions are run-level, so the per-act pane gate never confirms or drafts: wire_trust_minion.ts gate returns allow for every act in every mode and only records mode and rule (mode_<m>, sop:<name>, read_only, no_mode). Apprentice (ledger id 'advisor') asks per RUN: the runner/run.ts hook awaits runApprovals (mission/src/trust/run_approvals.ts, a per-node singleton) before opening the app, on the machine that carries the task out. HOW THE MODE REACHES THAT HOOK (this was wrong in the first version of this note and was a real gap): Modes.set pushes mission.mode only to minions that already hold a mission_tasks row, and a mode chosen at creation or before Start has none, so nothing is pushed. The working path is the task body: aux-node/src/missions.ts planDeps carries a late-bound 'modes' getter (set to wireTrustOverlord's handle.modes right after it is wired) so plan/fanout.ts missionStart and plan/work.ts takeWork stamp {mode} (fanout also sop_allow) on EVERY task body; wireTrustMinion learns it on task.assign (body.mode) and on mission.mode pushes (newer seq wins) into runApprovals.setMissionMode. The hook decides with runApprovals.modeOf(mission) FIRST (the freshest thing this node learnt, so a task queued as Operator follows an owner who switched to Apprentice meanwhile) and falls back to the body's own mode. Tests: aux-node/src/missions.test.ts 'every task body carries the mission's mode' goes through startMissions (mode from aux.toml default_mode, Start via web.startMission, chat work via web.takeWork); runner/run.test.ts covers learnt-beats-stale-body. Minion page: GET /mission/api/minion/mode (read-only, no POST) and GET/POST .../minion/run-approvals/<id> in minionui/ui.ts. Overlord: MissionChat.list merges runApprovals for tasks on the overlord's own machine (msg_id run:<n>, Approve/Deny); a minion's wait reaches the overlord chat as a task.progress line 'Waiting for the owner's approval on <node>...'. Run approvals never time out. Supervisor no longer gets default SOPs (modes.ts set()). The one approval in every mode is the Start press. Tried and ruled out: the core escalate/approvals broker for run approvals (the aux principal cannot decide on a minion); relying on the mission.mode push alone (no task rows yet at creation/Start). Watch out: chat/api.ts newTask (resume/redirect/ask follow-ups) does not stamp the mode; those tasks rely on the mode this node already learnt for the mission. recommend.ts / orders.ts / correlate.ts are dead paths (nothing drafts or confirms). The hook waits inside TaskRunner.onTask with no timeout: if the fleet lease expires while the owner is away, check fleet/src/minion runner behaviour.
