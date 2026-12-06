---
title: "R138c: No mission loads the shared canvas state and the minions' panes"
author: Heng
date: 2026-12-06
branch: v1011-canvas
id: l-8b80e32e
scope: repo
status: active
src: agent
touches:
  - "aux/packages/mission/static/operate.mjs#loadCanvasState"
  - "aux/packages/mission/static/operate.mjs#loadMinionPanes"
  - "aux/packages/mission/static/operate.mjs#applyMachinesForMinionPanes"
  - "aux/packages/mission/static/operate.mjs#postCanvas"
---

Decided: with 'No mission' picked, operate.mjs keeps the shared canvas state under the no-mission id NO_MISSION_APP_ID ('_none'): canvasStateUrl() uses state.selectedId || NO_MISSION_APP_ID, and loadCanvasState, postCanvas, applyMachinesForMinionPanes, loadMinionPanes, the canvas-state/machines poll handlers and closeStalePane no longer return early on an empty selectedId. So the owner's tab attached on a minion (God's Eye View on effibit01, via GET /mission/api/minion-panes?node=) and the panes the owner opened with no mission (owner_panes under '_none') show on the canvas, and a slot choice is shared by every screen on No mission. Why: canvasstate/api.ts accepts any mission id and minion_panes.ts / pane_route.ts runPaneOp 'list' are mission-free; only the page's !state.selectedId guards hid them (R138 learning l-3a760675 named this gap). Ruled out: a separate /canvas-state route without a mission (the reserved id reuses the route, owner check and the canvas-state.json store, the same choice as Open app). Watch out: wire_ui_overlord.ts onPaneCanvas still writes a slot only when the node has a selected mission, so an agent's slot choice does not reach the No mission canvas. Reuse: none (page-only guard change; nothing in Hermes or pi models this page).
