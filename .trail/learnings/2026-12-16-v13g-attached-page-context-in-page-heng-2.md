---
title: v13g attached page context in page chat turns
author: Heng
date: 2026-12-16
branch: sf/trellis-harness/t_b52396ca
id: l-2da3ca53
scope: repo
status: active
replaces: l-4711958e
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.test.ts
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/chat/task_context.ts
---

Decided: added attachedPageNote and ATTACHED_PAGE_RULE in aux/packages/aux-node/src/wire_ui_minion.ts, wired into ownerTurn via deps.explore.incoming + session().panes() + attachedTabPane (only when incoming has active_tab or attached_tabs, so normal messages never touch session()), and prepended to withTaskContext. Ruled out: modifying aux/packages/mission/src/chat/task_context.ts (outside owns) or using synthetic x-<tab_id> prefixes. Watch out: attachedPageNote truncates the head (pane_id + title + url) to fit under 299 chars so ATTACHED_PAGE_RULE is never cut mid-word.
