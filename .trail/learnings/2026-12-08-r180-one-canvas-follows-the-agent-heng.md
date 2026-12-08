---
title: "R180 one canvas follows the agent's pane"
author: Heng
date: 2026-12-08
branch: v1020-r180a
id: l-53a2fb53
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/pane_canvas.ts#emitPaneUse"
  - "aux/packages/mission/src/canvasstate/state.ts#agentUsesPane"
  - "aux/packages/mission/src/runner/run.ts#notePaneUse"
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/aux-node/src/missions.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - "aux/packages/mission/static/canvas-slots.mjs#isAgentOpenedPane"
  - "aux/packages/mission/static/pane-label.mjs#paneLabel"
  - "aux/packages/mission/static/ext-update.mjs#extOlderNotice"
  - aux/packages/aux-node/src/minion_pages.ts
---

Decided: the canvas follows what the agent DOES, not who opened a pane. Every agent pane call that succeeds (panes.ts paneRpcCall pane.act / pane.snapshot / pane.open) and the runner's step start (MissionRunner onPaneUse) call pane_canvas.ts emitPaneUse; the overlord listener (wire_ui_overlord.ts canvas-state mount) calls CanvasState.agentUsesPane(mission, key), which sets slots.main ONLY when the key differs from the stored agent_pane. So the owner's own pick holds until the agent moves to a different pane; do not make step start force the slot again, or every step yanks the owner's view back. The mission comes from the runner (setPaneUseMission -> runner.notePaneUse), never from the page's router selection (that is only the fallback for Agent Chat's helper with no running step); the v1.0.19 bug was the selection/saved slot winning. Cross-machine: a remote step's chat lines carry acting_pane (run.ts #reporter); missions.ts startOverlord turns them into emitPaneUse with node_id=from (pane_canvas.ts paneUseOfProgress). node_id set = another machine: it must not touch this machine's minionCanvas. Watch out: the minion page server whitelists static modules (minion_pages.ts PAGES): canvas-slots.mjs and ext-update.mjs are now imported there and must stay listed. Labels: pane-label.mjs paneLabel takes opts.machine/agentKey and canvas-slots.mjs paneWho ('owner tab' replaced 'extension'); operate.mjs adds a pane-id tail only when two labels still collide. Add-on version: BrowserExtService.view puts ext_version/ext_browser on each tab and status() names the OLDEST connected add-on. No Hermes/pi design fitted closer than the repo's own in-process bus (pane_canvas.ts onPaneCanvas, kept as the model: subscribers plus one registered resolver) rather than threading the runner through the pane socket. Ruled out: a page-side rule from minion active_at (no shared truth across screens) and a new fleet kind (task.progress already carries extras like step_try; core schema allows extra fields).
