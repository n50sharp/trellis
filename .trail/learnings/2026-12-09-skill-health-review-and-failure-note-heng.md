---
title: Skill health review and failure-note clean-up run as background jobs over aux-node bus methods
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_5293abaf
cost: { minutes: 18, tokens: 323770 }
id: l-4d43b08e
scope: repo
status: active
src: agent
touches:
  - aux/packages/skills/src/health_review.test.ts
  - aux/packages/agent-runtime/src/background/jobs/failure_notes.test.ts
  - aux/packages/agent-runtime/src/background/jobs/skill_health.test.ts
  - aux/packages/mission/src/learn/explore_skill.test.ts
  - aux/packages/mission/src/learn/r158_plan_journal.test.ts
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/agent-runtime/src/background/jobs/failure_notes.ts
  - aux/packages/agent-runtime/src/background/jobs/skill_health.ts
  - aux/packages/agent-runtime/src/review.ts
  - aux/packages/mission/src/learn/explore_skill.ts
---

Decided (v1.1.0 C15, R186): the review rules, the one curation-lane call and the failure-note grouping are pure functions in skills/src/health_review.ts (ruleReview, reviewSkillHealth, parseHealthReviewAnswer, groupFailureNotes, planFailureNoteCleanup); the background jobs agent-runtime/src/background/jobs/skill_health.ts (makeSkillHealthJob, also registered as the daily health_sweep, at most MAX_REVIEWS_PER_PASS=5, stops when ctx.signal aborts) and failure_notes.ts (cleanFailureNotes, undoFailureNotes) only fetch facts and write through aux-node. Rule order: skill edit + older version -> rollback, one machine fails/others work -> wait, page/app change -> repair (half or fewer steps missing; unknown total counts as repair only when <=1 step missing) or relearn (>half), never worked 30 days without repair -> retire; anything else = one ask, bad answer = 'needs attention, cause unclear'. Failure notes: per skill AND per agent the newest stays as 'skill <x>: see Skill health' (newest = last notes entry, else newest item), rest closed (items memory.forget, rewrite memory.edit = supersede; MEMORY.md notes via memory.manage forget/edit with the note ref = the C9 fingerprint delete; USER.md via notes.write); a single note is left alone unless the skill works again (skill.health status: state working, wobbly 0, not held) -> all closed. Undo data lives in the background agent's own home <home>/background/undo/<job>.json (atomicWriteJson) because aux-node keeps only 50 change lines of 200 chars; 'undo background change failure_notes:<run>' reaches jobs.ts runOwnerChangeJob (FAILURE_NOTES_UNDO_RE) without an aux-node change. review.ts now owns DO_NOT_CAPTURE (+ SKILL_FAILURES_LINE); jobs.ts DO_NOT_SAVE is the same string. plan_journal.ts keepOnePerLesson (also on parse); explore_skill.ts foldAttempt / failedTimes (n counts toward GAVE_UP_AFTER; the folded attempt takes the newest at/run/build and moves to the end). Reuse: Hermes curator.py (rules first, run report), background_review.py _DO_NOT_CAPTURE_BLOCK, learning_graph memory_fingerprint via C9 noteRef, VAOS trail_gate relevant_lessons -> notesNaming (V8); aux-sdk normaliseErrorText for 'same why'; nothing in pi fits (no skill health or memory clean-up). Ruled out: reading skill_run events from core in the background agent (core ledger.read lets an agent principal read only its own events) and opening node.db (the background agent reaches node state only over the bus). Watch out: aux-node does NOT yet serve skill.health_facts, skill.health_review or memory.agents; until an aux-node card adds them the skill_health/health_sweep jobs and the daily failure_notes job (no for_agent) end 'skipped' with a plain line (isMissingMethod). skill.health_facts should be built from memory/src/skill_runs.ts skillHealth/whatChangedFor/skillFailures into SkillReviewFacts. agent-runtime runs only flat src/*.test.ts: the two job tests are bridged from skills/src/health_review.test.ts.
