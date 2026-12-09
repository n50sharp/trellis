---
title: Background work waits for a quiet machine and runs one job at a time
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_6ad76374
cost: { minutes: 37, tokens: 475131 }
id: l-b859e06a
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/handover.ts
  - core/internal/budget/config.go
  - core/internal/budget/config_background_test.go
  - core/internal/policy/background_forbid_test.go
  - core/internal/policy/builtin/background.cedar
  - core/internal/policy/policy.go
  - aux/packages/aux-node/src/agent_profiles.ts
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/aux-node/src/background.test.ts
  - aux/packages/aux-node/src/background.ts
---

Decided (C17, R187/R189): one machine gate per aux-node process (aux-node/src/background_gate.ts BackgroundGate, reached through background.ts nodeBackground()) because the pieces live in two modules that share no object: api.ts owns AgentManager and CronService (bus events arrive in CronService.handleBusEvent, which forwards to gate.onBusEvent; the CronService constructor calls attachBackground with node.db, core and the agent manager), wire_services.ts owns missions and learning (it adds the busy sources 'mission' and 'learning', wires bg.next/bg.done into busHandlers and calls startBackground). Idle = no turn of any agent except 'background' + no busy source, held 60 s; turn_start aborts the lease and calls the stop listeners synchronously (MEMEVAL bg_stop_ms_p95 ~0.03 ms); one slot = in-process mutex + claim file (os.tmpdir()/trellis-background/job.claim, so Ryzen's overlord and its local minion share it). Load rules are the owner's load-guard: wait >= busy_pct 70, stop only when machine > 85 AND the background process > 30 % of ONE core (ps-style, like MINBUSY; with a 50 % cpu cap a share-of-machine reading would never fire), resume < 70, 60 s cool-down, 30 min most wait per idle window. The queue is node.db bg_jobs in memory/src/projection.ts applyBg, created IF NOT EXISTS like C4's outcomes (no schema_version bump: db.test.ts and memory.test.ts assert migrations == [1]). Jobs are derived: turn_outcome.review -> review (dedupe review:<session>, newest wins, keeps its place); cron_run of system:handover:day|week -> one handover job per agent with a user/assistant message in the last 24 h / 7 d (deterministic on rebuild, no extra write); cron_run of system:background:daily (registered by handover.ts, 30 min after the handover) -> curator, health_sweep, failure_notes; the first cron_job of system:background:daily -> migrate_profile, migrate_skill_format once (job_id = kind). Only owner_change writes bg_job. Failures: 1 h then 6 h, the third failure is gave_up (the card's test says 3 failures; the design's extra 24 h step was dropped). bg_job_run carries kind and for_agent beyond the card's field list so sessions.ts can write 'Reviewed overlord's turn ...' lines. Ruled out: putting the gate in AgentManager options (api.ts not owned), a bg_job event per handover agent (card: only owner_change writes one), schema v3. Watch out: (1) core needs an OS account 'background' on every node (core/cmd/trellisd/assist_account.go creates only overlord-assist/plan) or proc.launch says agent does not exist; (2) nothing launches and handover.ts keeps calling context.handover until agent-runtime/src/background/main.ts (C18, BACKGROUND_ENTRYPOINT) exists; handover.test.ts passes useBackground explicitly, but its last test (startAuxApiServer, real bus) uses the default and must be updated when C18 lands; (3) AgentManager.listAgents puts 'background' LAST because nodeDefaultAgent / wire_ui_minion take listAgents()[0]; the minion directory still lists it to the planner; (4) the gate's settle after a busy source only counts from when someone looked (launcher tick 5 s, trials 2 s, sampler 10 s); (5) plan_self and the R181 explore queue are not busy sources yet (files not owned). Reused: Hermes agent/review_idle_queue.py (quiet clock, settle, one slot per session), agent/idle_schedule.py claim_run/release_run + interval_due seeding (background.ts staleKinds), approval/detection/remote_vcs.py spellings -> core/internal/policy/builtin/background.cedar (compiled into the hard line: every git push, pr/mr merge, release create/edit/delete/upload, gh api writes, for principal agent background only); owner load-guard; VAOS 26 h heartbeat. H1: core/internal/budget/config.go withHelperDefaults gives 'background' an explicit 0 day entry; core/internal/api/api.go:1199 only limits agent principals, so aux-node may append for agent_id background or any other agent.
