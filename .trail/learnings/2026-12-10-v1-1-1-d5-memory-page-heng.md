---
title: "v1.1.1 D5 Memory page conflicts, fact history, sleep quotes"
author: Heng
date: 2026-12-10
branch: sf/trellis-harness/t_816487ab
id: l-4e24f7e4
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/memory.mjs
  - aux/packages/mission/static/memory.css
---

Decided: updated aux/packages/mission/static/memory.mjs and aux/packages/mission/static/memory.css to render D2 conflict pairs side-by-side in .memory-conflicts-list (buildConflictPairs deduplicating symmetric conflict_with pairs and handling one-sided filtered pairs, hidden when empty, with hint 'To settle it, tell Kheira: keep <id> / keep <id>'), D1 fact history via factHistoryText() walking row.supersedes chains across st.items to format 'since D Mon (before: ...)' in p.memory-row-fact, and D3 sleep-pass change quotes via extractFromQuotes() rendering row.from [{event_id, words}] in .memory-change-quotes alongside hintFor() undo words 'To change it, tell Kheira: undo background change <id>'. In memory.css, added .canvas-panel:has(.memory-panel:not([hidden])) { z-index: 25; overflow: visible; } so the Memory panel is never clipped on overlord or minion, widened .memory-panel to min(560px, calc(100% - 16px)), and set max-width: 100% on .memory-panel .memory-search to override minion-operate.css .canvas-controls input (260px). Ruled out: adding Keep/Edit/Delete/Undo buttons or removing conflicting items from .memory-items-list (keeps C10 search and row counts intact; page stays strictly read-only). Watch out: formatShortDate() parses YYYY-MM-DD directly instead of Date.prototype.toLocaleDateString so UTC timestamps like 2026-12-09T00:00:00Z never shift a day across timezones; minion-operate.css caps .canvas-controls input at 260px so .memory-panel .memory-search must override max-width.
