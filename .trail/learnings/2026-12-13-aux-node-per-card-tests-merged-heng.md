---
title: aux-node per-card tests merged into one file per module; share test now lives only in mission
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_00ffaa9f
cost: { minutes: 25, tokens: 38463 }
id: l-64963329
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/api.test.ts
  - aux/packages/aux-node/src/browser_ext.test.ts
---

Decided: memory, browser_ext, wire_ui_minion, panes, wire_ui_overlord, mission_http, api and r181_minion_queue .test.ts are the keep files; a new case for those modules goes there. 45 files / 10873 lines became 8 / 10025 (the A3 estimate of 1500 lines is not reachable by moving tests; the rest is test bodies). memory_health.test.ts stays apart (A3 did not merge it). wire_ui_skills_share.test.ts is deleted, not folded in: its two tests sit with the same titles in mission/src/learn/http_share.test.ts.
Proof on Ryzen, before (1e11bbfe) vs after: 1069 pass then 1067, 1 skip both; the sorted spec titles differ only by those two share tests. Per-file union coverage over the merged files loses lines only the share test reached (skills_sync.ts, adopt.ts, share_pack.ts and others); adding mission http_share.test.ts gives 0 lines lost. So judge skill-share coverage from the mission suite, not aux-node alone.
Watch out: tests in one file share module state now. browser_ext.test.ts until() polls wall-clock; wire_learn.test.ts 'Learn API: a denied card records nothing' failed once on Ryzen and passed on retry (file not touched here).
