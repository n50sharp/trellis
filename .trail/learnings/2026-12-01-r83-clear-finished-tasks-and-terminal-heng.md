---
title: "R83 Clear finished tasks and Terminal Clear: hide, never delete"
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_1cb68a70
cost: { minutes: 20, tokens: 170801 }
id: l-b54c4741
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/terminal.css
  - aux/packages/mission/static/terminal.mjs
  - aux/packages/mission/static/terminal.test.mjs
  - aux/packages/mission/src/ui/r83.static.test.ts
  - aux/packages/mission/static/minion-operate.css
  - aux/packages/mission/static/minion-operate.html
  - aux/packages/mission/static/minion-operate.mjs
  - aux/packages/mission/static/minion-operate.test.mjs
  - aux/packages/mission/src/minionui/r83.test.ts
  - aux/packages/mission/src/minionui/ui.ts
---

Decided: Clear finished (POST /mission/api/minion/tasks/clear in mission/src/minionui/ui.ts) keeps a cleared_before time plus the ids of tasks still running/waiting at that moment in <stateDir>/minion-tasks-cleared.json; GET /tasks filters on it. The keep-ids are needed so a task running at the clear still shows when it finishes later (a pure time cut would hide it). Finished = done|blocked (the runner reports failed and cancelled as blocked). Audit row minion_tasks_cleared {count} goes to deps.audit, default a line in <stateDir>/minion-audit.jsonl. Ruled out: a ledger append of that kind, because core/internal/events has a closed kind list (not in this card's owns); if the owner wants it in the core ledger, add the kind there and pass audit from wire_ui_minion.ts. The 20-finished cap and Show older (N) are client side (paintTasks in static/minion-operate.mjs). Terminal Clear (static/terminal.mjs clearScreen) stores {call_id, at} per page in localStorage (key trellis.terminal.clear:<pathname>); loadCalls sends ?after=<clear point> when the list is empty; typed-command rows older than the clear time are filtered in loadRows. The 200 row cap now counts dropped calls into hiddenOlder and shows '<N> older calls hidden'. Watch out: ToolFeed keeps only the newest 200 calls server side, and an ?after id the server no longer knows returns everything again. Do not import live-feed.mjs from terminal.mjs or minion-operate.mjs: minion pages do not serve it (python3 ~/.hermes/scripts/trellis/minion_imports_check.py . must print 'imported but not served: []').
