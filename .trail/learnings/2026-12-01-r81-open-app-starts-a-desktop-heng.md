---
title: R81 Open app starts a desktop app by name (both pages)
author: Heng
date: 2026-12-01
branch: sf/trellis-harness/t_99a31a42
cost: { minutes: 8, tokens: 169944 }
id: l-7dbcb73f
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/openapp/api.ts
  - aux/packages/mission/src/openapp/desktop.test.ts
  - aux/packages/mission/src/openapp/minion.ts
  - aux/packages/mission/src/openapp/service.ts
  - aux/packages/aux-node/src/r81_open_desktop.test.ts
  - schema/v1/events.json
---

Decided: a desktop request is {desktop_app} (no url, no allow step: the owner's click is the approval). One shared function, startDesktopApp in mission/src/openapp/minion.ts, calls NodeDesktop.launch and builds the answer {pane_id 'desktop:<handle>', title, desktop_app, app, window{title,process,pid}, window_query{name,process}, source}; the fleet minion (createOpenAppMinion desktop getter), the overlord's in-process path (wire_ui_overlord askLocalDesktop, a second dep next to askLocal so web Open app keeps its E_PANE_UNAVAILABLE 409) and the minion page host (createMinionPaneHost openDesktop) all use it. The node's desktop travels as a getter: panes.ts keeps a module registry (setNodeDesktop/nodeDesktop, like setNodeLearnedOps) because main.ts and fleet.ts are not in this card's files; wire_services passes localDesktop to missions to wire_ui_overlord, wire_ui_minion defaults to nodeDesktop; tests pass a fake getter. No desktop -> the machine answers E_NOT_SUPPORTED and service.openDesktop rewrites the words to name the machine ('Desktop apps are Windows only; <machine> is not a Windows machine.'); any other failure keeps the helper's own code and words. One pane_opened row: the overlord service writes it for the overlord and fleet paths; the minion page writes its own through core ledger.append (a desktop window has no pane controller to write it). Row fields: pane_id, agent_id, app 'desktop:<name>', source 'owner_open_app' (same as the web row), reason, mission_id, task_id (empty strings when there is none), desktop true, window_title, window_process, note. Close app on a 'desktop:' id answers E_NOT_SUPPORTED in service.close, the minion handler and the page host (checked before the online test). Ruled out: a new fleet kind (the core's kinds are a closed set, the request rides terminal.run like web open_app); editing mission/openapp/index.ts or fleet.ts (not owned). Watch out: schema/v1/events.json lists pane_opened source as cdp|desktop only, but the web row already uses owner_open_app and the core does not reject it, so the desktop row follows the web row; the minion page host exists only when the node has a pane controller (w.panes), so a Windows minion with [pane] off has no page Open app for desktop apps yet; ApplicationFrameHost is left out of window_query (Calculator is found by title); not run on a real Windows machine.
