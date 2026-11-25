---
title: T184 Rules tab browser-safe static module
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_73721056
id: l-79814bf0
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/rules-tab.mjs
---

static/rules-tab.mjs runs directly in the browser without a bundler, so it implements describeRule() locally matching src/rules/model.ts instead of importing .ts files, and calls PUT /mission/api/rules/draft before POST /mission/api/rules/check when dirty so Publish receives the compiled Cedar bundle.
