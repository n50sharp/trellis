---
title: "Skill health: one failure fingerprint in aux-sdk, three derived tables, no schema bump"
author: Heng
date: 2026-12-09
branch: sf/trellis-harness/t_6470d3e5
cost: { minutes: 23, tokens: 258467 }
id: l-0f398683
scope: repo
status: active
src: agent
touches:
  - aux/packages/memory/src/db.ts
  - aux/packages/memory/src/evalset/skill_runs_fixture.jsonl
  - aux/packages/memory/src/projection.ts
  - aux/packages/memory/src/skill_runs.test.ts
  - aux/packages/memory/src/skill_runs.ts
  - aux/packages/aux-sdk/src/fingerprint.test.ts
  - aux/packages/aux-sdk/src/fingerprint.ts
  - aux/packages/aux-sdk/src/index.test.ts
  - aux/packages/aux-sdk/src/types.ts
  - core/internal/events/events.go
---

Decided: the failure fingerprint lives once in aux-sdk/src/fingerprint.ts (failureFingerprint = hash12 over skill, error_code, failed_step.index, normaliseErrorText); later warning grouping must import it, never copy it. normaliseErrorText masks with the K2 module (aux-sdk redact.ts redactSensitiveText) BEFORE lowercasing and replacing urls, quoted values, uuids, ISO times, clock times, ids (6+ chars with a digit, or 8+ hex) and numbers with #, then joins runs like '#, #' into one '#' and cuts at 200 chars. hash12 is Hermes agent/learning_graph.py memory_fingerprint (sha256 of the trimmed text, 12 hex). skillHash(text) drops the Test run / Steps version / Tool way / Direct way lines and the 'test' key of the json trellis-learned block (skillfile.ts testPatches writes both), so a new test result keeps the hash; text skills hash the SKILL.md bytes as they are. memory/src/skill_runs.ts projects skill_run, skill_health_review, skill_hold_lifted and skill_write (archive retires, create un-retires) into skill_runs / skill_failures / skill_health; healthOf and whatChanged are pure. The design's 'node.db migration v4' is NOT a schema_version bump: like C4 outcomes and C17 bg_jobs the tables are SKILL_RUNS_SQL with IF NOT EXISTS on every open (db.ts), because a bump makes an older build refuse node.db after a release rollback. Added a fifth state 'untested' (no judged run) so a new skill is not called working. held_since/hold_fp are derived in the projection for C14's guard: the 2 newest judged runs share fp, skill_hash and app_version, learned skills only, newer than the last skill_hold_lifted (after an owner try-again one more identical failure re-holds). A review applies only when its first_bad_run equals the current one and is cleared when the streak ends. Counters runs/good_runs/good_test_runs/bad_runs (Hermes tools/skill_usage.py record shape) keep totals after pruning to newest 50 + last good + first bad + first of every fp. Ruled out: a skill_writes table (C15 reads skill_write from the ledger and passes writesBetween to whatChanged); counting 'held' runs as judged (they add no news; they are grouped in skill_failures only). Watch out: fingerprint.ts and the new types are not exported from aux-sdk index.ts and skill_runs.ts is not exported from memory index.ts (not owned): import by relative path ../../aux-sdk/src/fingerprint.ts, or add the exports in C13. learn_replayed/learn_tested DID reach the ledger: core ledger.Append only refuses an empty kind (events_test.go TestSkillHealthKinds appends one to a real ledger); wire_learn.ts .catch(() => undefined) would only hide a down core. One good agent run then two failures stays 'working' by design 5.2 (needs a good test run or 2 good runs).
