---
title: M10 lesson_use ranking and evalset/bus constraints
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_3bc24c0d
id: l-0f97b16f
scope: repo
status: active
src: agent
---

Decided: db.ts LESSON_USE_SQL adds lesson_use(item_id, used, helped, hurt, last_used) in DERIVED_TABLES with IF NOT EXISTS (no schema_version bump). projection.ts applyOutcome identifies lesson items via LESSON_ITEM_SQL (memory_facts.subject='lesson' OR lower(ltrim(text)) LIKE 'lesson:%'), strips optional 'item:' prefix from recall_ids, increments used/helped/hurt on the first turn_outcome for turn_id, and adjusts helped/hurt delta on late update:true owner_signal corrections; listLessons(db, {agent_id, days}) lists open lessons in the window ordered by helped - hurt DESC. recall.ts drops hurt >= 2 with helped === 0 under the D4 floor (q.abstain !== false; items stay open in memory_items) and orders lesson hits by helped - hurt via a slot-preserving sort after score sort so non-lesson ranking stays unchanged and the comparator stays transitive. memory_manage.ts adds action 'lessons' with optional integer days (1..365). Ruled out: ordering by helped - hurt ahead of score in a single comparator (intransitive when mixed with non-lesson items). Watch out: (1) eval.ts loadEvalCases() globs every evalset/cases-*.json and eval.test.ts pins 50 M6 cases against fixture.jsonl, so any extra cases-*.json file in evalset/ breaks eval.test.ts and recall_abstain.test.ts unless excluded in eval.ts; (2) memory_manage sends bus memory.manage to aux-node/src/memory.ts manage(), which rejects actions not explicitly handled there.
