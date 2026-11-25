---
title: "T166 audit export links for 0, 2, or 3 categories"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_d1eadf6c
id: l-fa4ad050
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/audit-tab.mjs
  - aux/packages/mission/static/audit-tab.test.mjs
  - aux/packages/mission/static/audit.css
---

In aux/packages/mission/static/audit-tab.mjs, GET /mission/api/<id>/audit only accepts a single ?category= or all categories, so buildAuditExportLinks now emits client-side filtered data: URLs from lastPayload (matching audit.ts CSV columns and JSON shape) when 2 or 3 categories are selected, and returns empty links (disabling the buttons via setExportLink and .audit-export-btn.is-disabled in audit.css) when 0 categories are selected or no payload is available.
