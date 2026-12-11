---
title: M10-M12 Memory page Lessons and Workflow skills lists
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_8cfdb266
id: l-001b660a
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/memory/memory_http.ts
  - aux/packages/aux-node/src/memory.ts
  - aux/packages/mission/static/memory.mjs
---

Decided: (1) Added lessons and workflows to MEMORY_LISTS and MemoryReadView in aux/packages/mission/src/memory/memory_http.ts (K2 maskRow and 405 GET-only apply automatically to both overlord missions.ts and minion_pages.ts nodeMemoryHttp); (2) In aux/packages/aux-node/src/memory.ts, #lessonRows joins listLessons with outcomes (via outcomes.event_id or ledger_events.session_id/seq) for source task+result and checks memory_items.fleet_version + fleet_share/ledger_events for from_node; #workflowRows scans agent and shared/background SkillStore roots plus .archive via loadSkills/loadSkillDir/readUsage/skill_health and workflow_seen+outcomes for 2-matching-runs provenance; (3) In aux/packages/mission/static/memory.mjs + memory.css, added read-only Lessons and Workflow skills sections treating 404 on the two new routes as empty so older 4-route test stubs stay green, and separated badges with visually hidden .memory-row-sep spaces so FakeDocument textContent preserves word boundaries. Ruled out: putting workflow_fingerprint at frontmatter top-level only (skills/src/spec.ts liftMetadata only lifts KHEIRA_KEYS, so metadata.workflow_fingerprint stays nested under frontmatter.metadata). Watch out: workflow skills are created by the background agent, which has no memory_items rows, so #workflowRows must include background and skill_write/skill_run ledger agents explicitly.
