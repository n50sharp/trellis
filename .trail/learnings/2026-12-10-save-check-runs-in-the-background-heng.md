---
title: "Save check runs in the background on older items only, conflicts stay open on both sides"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_ade10b56
cost: { minutes: 25, tokens: 361648 }
id: l-67e23d57
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/background/save_check.ts
  - aux/packages/memory/src/conflicts.test.ts
  - aux/packages/tools/src/memory_manage_m7.test.ts
  - aux/packages/mission/src/memory/conflicts_http.test.ts
  - aux/packages/agent-runtime/src/save_check.test.ts
  - aux/packages/aux-node/src/memory_m7.test.ts
  - core/internal/events/events.go
  - schema/v1/events.json
  - aux/packages/agent-runtime/src/background/jobs.ts
  - aux/packages/memory/src/projection.ts
---

Decided: v1.1.1 D2 save check. memory/src/projection.ts queueSaveCheck queues one save_check job per memory_write op add (job_id save_check:<item>, once ever) unless agent or payload.by is background; the review job (agent-runtime background/jobs.ts reviewTools -> checkReviewSave) checks its own remember in place with the same saveCheck (background/save_check.ts), because its writes carry by=background and queue nothing. aux-node memory.ts memory.save_check_facts compares the new item only with OLDER open items (rowid < the new one's) for both the exact twin (normaliseText) and the recall candidates, so two checks of a pair can never close both sides or let an old item 'update' a newer one. Conflicts: memory.flag_conflict appends ledger kind memory_conflict {a,b,why,by}; derived table memory_conflicts (db.ts CONFLICTS_SQL, IF NOT EXISTS, no schema bump) stores a<b, one row per pair; a pair is open while both items are open, so memory_manage keep just closes the other side with memory.forget (no resolve event). subject/kind go into D1 via memory.set_fact (memory_write op update), which refuses when another open item holds the fact. delete from the model is only applied when RETRACTION_RE matches the new text; otherwise it is downgraded to a flagged conflict. Ruled out: the recall score as the 'nothing similar' floor (it mixes recency + importance, every hit scores high); SAVE_CHECK_FLOOR is word overlap of the shorter text (0.2) until D4's recall floor exists. Ruled out: a new memory_write op for conflicts (core does not validate kinds, ledger.go only requires a kind, so a new kind is fine). Watch out: memory_conflict is not listed in core/internal/events/events.go or schema/v1/events.json (not owned by D2); audit.Recorder would refuse it but aux-node appends through ledger.append, which accepts any kind. A node.db rebuild re-queues save_check for open items without a bg_job_run; the job is idempotent (closed items skip). Secret items never go to the model.
