---
title: mission shared http helper (n20)
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_b376c28f
id: l-3d57c99d
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/http.ts
---

Decided: centralized mission HTTP helpers in aux/packages/mission/src/http.ts (ERROR_STATUS, JSON_HEADERS, NOSNIFF_HEADERS, fail, readJsonObject, sendJson, sendError) and migrated the 27 owned route/service modules (store/api.ts has no HTTP helpers). Ruled out: changing bad-JSON or body-cap defaults here—each module keeps its current cap (8 KB browserext/http.ts, 16 KB fast/api.ts and learn/plan_journal_http.ts, 64 KB with 413 canvasstate/api.ts, 64 KB minionui/ui.ts, 256 KB web/routes.ts, uncapped elsewhere), empty-body rules (web/routes.ts allowEmpty:false on write bodies), and legacy response envelopes (backup/api.ts, updates/api.ts, traces/api.ts). Watch out: browserext/http.ts overrides E_UNAVAILABLE to 429 (ERROR_STATUS uses 503); memory/memory_http.ts keeps redacted catch-block errors (only E_BAD_REQUEST/E_NOT_FOUND map to 400/404). Not done (out of scope/unowned): assist/approvals.ts, assist/learn_review.ts, learn/http.ts, ops/index.ts, route-table helper, and coerce helpers (n21).
