---
title: audit reads imported events via ledger.read
author: Heng
date: 2026-11-25
branch: sf/trellis-harness/t_726e343a
cost: { minutes: 1, tokens: 49403 }
id: l-af05abda
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/trust/audit.ts
---

handleAudit pages ledger.query for local events and ledger.read{filter:{imported:true}} (cursor import_seq) for minion events: event_index never holds imported rows. approval_decided has no decision field, so decision() falls back to reason text. Mission rows have only created_at/updated_at, so the stop window is that range and absent without a mission row. Rows sort by ts then seq since imported seqs are the origin's. head_seq comes from the optional head port (ledger.head); T164 must pass read and head in deps.
