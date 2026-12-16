---
title: v13g attached page context in page chat turns
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b52396ca
id: l-4711958e
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/chat/task_context.ts
---

Decided: added attachedPageNote and ATTACHED_PAGE_RULE in aux/packages/aux-node/src/wire_ui_minion.ts and wired it into ownerTurn via deps.explore.incoming + session.panes() + attachedTabPane, prepended to withTaskContext. Ruled out: modifying aux/packages/mission/src/chat/task_context.ts (outside owns). Watch out: attachedPageNote caps output at 299 chars.
