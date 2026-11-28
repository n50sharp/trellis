---
title: R38 terminal shows agent tool calls from the ledger
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_01b932e4
cost: { minutes: 8, tokens: 154347 }
id: l-0bd9cffd
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/terminal/toolfeed.ts
  - aux/packages/mission/src/terminal/toolfeed.test.ts
  - aux/packages/mission/static/terminal.mjs
  - aux/packages/mission/src/terminal/service.ts
  - aux/packages/mission/src/terminal/api.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/mission/src/assist/approvals.ts
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/mission/src/web/routes.ts
  - aux/packages/mission/src/minionui/ui.ts
---

Decided: the Terminal panel's tool-call lines come from a ToolFeed (aux/packages/mission/src/terminal/toolfeed.ts) that reads the ledger the runtime already writes (ledger.read kinds tool_call, tool_result, approval_requested/decided/expired; loop.ts appends them) and keeps the last 200 rows in memory. No schema/events.json change was needed. Routes GET /mission/api/terminal/calls and POST .../calls/<id>/decide are in terminal/api.ts (overlord) and minionui/ui.ts (minion, deps.toolFeed). Approve/Deny calls feed.decide -> ChatApprovals.decide, the same function Agent Chat uses, so there is ONE approval. Redaction (redactText/redactValue) runs on args and results before a row is stored. Page: terminal.mjs filter select 'All tool calls' (default) / 'Commands only'; updates by the SSE 'terminal' event (feed.emit reuses it) plus the 5 s timer poll. Ruled out: a new SSE event name (the page already listens to 'terminal'); matching approvals by text. Watch out: an approval_requested without tool_call_id is linked to the newest open call of the same turn_id, so if the runtime ever runs two approval-gated calls in one turn at once, add tool_call_id to the approval payload. The minion page (minion_pages.ts, not in this card's owns) still has to mount terminal.mjs; the minion API side exists. Mission filter is a substring match on session_id.
