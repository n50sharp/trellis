---
title: "R180 one canvas: follows the agent until the owner picks, then the pick stays"
author: Heng
date: 2026-12-08
branch: sf/trellis-harness/t_e18c3da5
cost: { minutes: 10, tokens: 154464 }
id: l-caf77923
scope: repo
status: active
replaces: l-53a2fb53
src: agent
touches:
  - aux/packages/aux-node/src/pane_canvas.test.ts
  - aux/packages/aux-node/src/r180_agent_pane.test.ts
  - aux/packages/mission/src/canvasstate/r180_agent_pane.test.ts
  - aux/packages/mission/src/canvasstate/r180_owner_pick.test.ts
  - aux/packages/mission/src/canvasstate/state.test.ts
  - aux/packages/mission/src/minionui/ui.test.ts
  - aux/packages/mission/static/r180-canvas.test.mjs
  - aux/packages/mission/static/r180-owner-pick.test.mjs
  - aux/packages/aux-node/src/pane_canvas.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
---

Decided (Cheng 8 Dec, 'Remove the second canvas' and 'Never; your pick stays until you change it'): the Operation page and the minion page have ONE canvas, and it follows what the agent DOES, not who opened a pane, but only while the owner has no pick of his own.

How: every agent pane call that succeeds (panes.ts pane.act / pane.snapshot / pane.open) and the runner's step start (MissionRunner onPaneUse) call pane_canvas.ts emitPaneUse; wire_ui_overlord.ts calls CanvasState.agentUsesPane(mission, key). canvasstate/state.ts keeps per mission agent_pane and owner_pick: agentUsesPane always records agent_pane and moves slots.main only when owner_pick is not set. setSlot('main') and addOwnerPane(.., 'main') are the OWNER's pick (ownerPicks): owner_pick=true, except a pick of the agent's own pane or '' (No pane / close) which drops it so the canvas follows again; clearSlot and removing the picked pane also drop it. canvas-state.json from an older Kheira has no owner_pick, so it follows. An agent naming a canvas (onPaneCanvas, pane_open canvas main) is an agent move: agentUsesPane, never setSlot, or the agent would set the owner's pick. The minion page canvas (canvasstate/minion.ts) has the same rule: setMain = owner (POST /mission/api/minion/canvas), agentUses = agent (pane_canvas.ts), get() says owner_pick. The view carries owner_pick so the pages skip their D78 client auto-switch to new agent panes while it holds (operate.mjs renderPanePickers, minion-operate.mjs applyPanesData), and show 'The agent is working in <label>' (#canvas-agent-note-main / #canvas-agent-note) when the shown pane is not the agent's.

Second canvas: oneCanvasState (wire_ui_overlord.ts) hides a stored second slot and answers 400 to setting it; the state code still knows 'second' only so the clean-up finder can clear a stale one.

Speed: the canvas follows within ~2 s because operate.mjs polls canvas-state with getIntervalMs = 2 s while any mission runs (12 s otherwise, ?rev= keeps it cheap). Ruled out: pushing slot changes on an event stream (no canvas channel exists; the poll is one small call).

Watch out: do not make step start or the agent moving force slots.main while owner_pick holds; that was the old r180a rule ('pick holds until the agent moves') and Cheng rejected it. Mission comes from the runner (setPaneUseMission -> runner.notePaneUse), the page's router selection is only the fallback for Agent Chat's helper. node_id set on a pane use = another machine: must not touch this machine's minionCanvas. minion_pages.ts PAGES must keep listing canvas-slots.mjs and ext-update.mjs. Ruled out: a page-side rule from minion active_at (no shared truth across screens) and a new fleet kind (task.progress already carries acting_pane).
