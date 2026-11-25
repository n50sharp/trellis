---
title: T166 Audit tab query and FakeDocument attribute matching
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_d1eadf6c
id: l-ae084536
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/audit-tab.mjs
---

In aux/packages/mission/static/audit-tab.mjs, GET /mission/api/<id>/audit accepts a single ?category= or omitted for all; when 2-3 categories are selected, omit ?category= on the request and filter client-side in buildAuditTableModel. Also set data-* via setAttribute alongside dataset so FakeElement.matches('[data-...]') works in DOM-free tests.
