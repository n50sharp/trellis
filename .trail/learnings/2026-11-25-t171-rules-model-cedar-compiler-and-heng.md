---
title: "T171 rules model, Cedar compiler, and drafts"
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_3f31ad70
id: l-0bcd78b0
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/rules/compile.ts
  - aux/packages/mission/src/rules/drafts.ts
  - aux/packages/mission/src/rules/model.ts
---

Implemented RuleRow describe() in model.ts, compile()/parse() in compile.ts, and createDrafts() in drafts.ts. Optional Cedar Resource attributes (argv, class) are guarded with 'resource has' per policy/schema.cedarschema. Endpoint port and row note are preserved via // port: and // note: comments above @id("rule-...") so compile->parse->compile is lossless because Resource has no port attribute in schema.cedarschema. createDrafts exposes both put() and save() writing atomically to <dir>/draft.json.
