---
title: "Operation page: mountOperate split into controllers over one pane index"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_3784e946
cost: { minutes: 1, tokens: 3126 }
id: l-f7f38ae4
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/static/operate.mjs
---

## Decided
- v1.2.0 N32: aux/packages/mission/static/operate.mjs (was 2,758 lines, one mountOperate closure) is now a 974-line wiring of
  controllers that each get { doc, api, state } and look up their own elements by id: operate-panes.mjs
  (createPanesController: canvas state, minion panes, picker/source list, the canvas, stale panes, Open app, Terminal),
  operate-startbar.mjs (mission state words, createMissionPickerController for the header list, createStartBarController
  which also draws the #mission-state pill), operate-drawer.mjs (createDrawerController, renderAlertsTab),
  operate-reset.mjs (createResetController: Reset dialog plus restart.mjs's Restart dialog).
- buildPaneIndex(state) in operate-panes.mjs is the only place the four pane lists (state.panes, ownerPanes, agentPanes,
  minionPanes) are merged: byKey (owner > agent > machine > minion, with an origin tag; origin "minion" is the old
  isMinionOnly), forMission (board panes that are open, then owner/agent panes not on the board), grouped (minion-only panes
  per node), known (the picker list), all (known + off-board machine panes, the source list). The controller rebuilds it
  only when one of those arrays is replaced, so the lists must never be changed in place (onAppOpened/onAppFailed assign
  new arrays for that reason).
- Old names: renderPanePickers -> panes.render, applyCanvasChoice -> show, commitSourceChoice -> commit, onAppClose ->
  closeApp, findPaneByKey -> paneIndex().find, renderMissionPicker/renderMissionButton -> picker.render/renderButton,
  setDrawerOpen/setResetDialogOpen -> drawer.setOpen/reset.setOpen (the mountOperate handle keeps the old keys).
- Deleted: the HTMLCollection.prototype.some patch (no product module calls children.some; tabs-approvals.mjs, its reason,
  was deleted earlier), operate's paneOptionKey (same as canvas-slots.mjs paneKeyOf), the per-slot maps of the one canvas,
  the loadMinionPanes throttle and the loadCanvasState ?rev branch (every caller passed force), the "stop" branch of the
  block action, the typeof === "function" guards on opts (deps resolved once).
- buildPaneIndex does not dedupe rows inside one minion group, because the old picker listed a duplicate /minion-panes row
  twice and the card asked for the same behaviour.

## Tried and ruled out
- Moving the canvas poll (startCanvasPoll), the Watch/Learn getPane or the memory/learn/floating imports out of operate.mjs:
  tests outside this card read operate.mjs source (r180-owner-pick canvasLivePollMs/getIntervalMs lines, learn.test getPane
  return line, memory/operate imports, floating.mjs, idlePollMs: 12000, operate-parts shared-module imports), so they stay.
- Dropping the DOM ?.() guards (removeAttribute, removeEventListener, closest, insertBefore, dispatchEvent): FakeElement in
  src/kanban/fakedom.ts lacks them, so they are load-bearing for every operate test; only the opts guards went.

## Watch out
- operate-split.test.mjs pins the picker (select mode, source-list mode, sample mode) on overlapping fixtures; the sample
  board lists pane-logs before pane-main (filterPanelPanes order), as the old code did.
- mountAssistMaximize stays exported only because operate.test.mjs checks its typeof; nothing calls it.
- Sample-mode branches were left as they are (owner decision) and the page events contract is v1.3, not this split.
