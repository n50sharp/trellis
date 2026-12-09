---
title: "Background skill-health review is switched on: bus methods served by the memory service, one job per broken streak"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_541b8813
cost: { minutes: 18, tokens: 205642 }
id: l-f6f16e26
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/memory_health.test.ts
  - aux/packages/memory/src/projection_health.test.ts
  - aux/packages/aux-node/src/agents.ts
  - aux/packages/aux-node/src/memory.ts
  - aux/packages/memory/src/projection.ts
  - aux/packages/memory/src/skill_runs.ts
  - aux/packages/aux-node/src/memory_c9.test.ts
  - aux/packages/aux-node/src/owner_profile.test.ts
  - aux/packages/agent-runtime/src/background/runtime.ts
  - aux/packages/aux-node/src/background.test.ts
---

Decided (v1.1.0 C15b, R186): aux-node memory.ts serves skill.health_facts (healthFacts -> SkillReviewFacts built from memory/src/skill_runs.ts skillHealth rows, whatChanged, skillFailures; skill_write events read once with a filtered core read only when ledger_events shows one since G), skill.health_review (healthReview: one skill_health_review event, agent_id background, cause/why through aux-sdk redact.ts redactSensitiveText; a first_bad_run that is no longer current returns {stale:true} and writes nothing) and memory.agents (agents: memory_items + ledger_events agents, never background); all backgroundOnly. They are listed in agents.ts BUS_EXTENSION_METHODS as the card asked, and the extension loop falls back to memory.ts memoryExtensionHandler(this.memory, method) when no node service offers them, so no wire_services.ts change was needed and the C9 rule (memory-bus methods never listed twice) still holds because these three are NOT in MEMORY_BUS_METHODS. memory/src/projection.ts queueSkillHealth runs after applySkillEvent for each skill_run: state broken_after_working, not retired, review_for <> first_bad_run -> enqueueBg job_id skill_health:<skill>:<first_bad_run>, ref skill:<skill>, dedupe_key skill_health:<skill> (Hermes agent/review_idle_queue.py one slot per key, newest wins). Ruled out: queueing never_worked skills per run (the daily health_sweep covers them; nothing broke) and writing a bg_job ledger record from aux-node (the job is derived from the skill_run already in the ledger, so a rebuild gives the same rows). Inferred facts, watch out: older_version = a skill_write (not create/archive) between G and B or a steps_version change (every write keeps the old version first); repaired = such a write after B other than rollback; steps_total comes only from a json trellis-learned block in <home>/skills/<name>/SKILL.md of the agent that ran B, else null. Nothing in pi fits (no job queue or skill health). Tests: aux-node memory_health.test.ts (real agent socket via testutil startFakeCore + AgentManager, end to end bg.next -> makeSkillHealthJob -> skill.health_review) and memory projection_health.test.ts.
