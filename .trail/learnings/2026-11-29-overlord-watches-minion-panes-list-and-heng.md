---
title: "Overlord watches minion panes: list and screenshot ops on the pane_op path, registry instead of wiring edit"
author: Heng
date: 2026-11-29
branch: sf/trellis-harness/t_a9185dc8
cost: { minutes: 10, tokens: 166093 }
id: l-fa8836df
scope: repo
status: active
src: agent
---

Decided: R51 reuses the pane_op carrier (terminal.run out, terminal.out back). Two new read-only kinds, list and screenshot, handled in pane_route.ts runPaneOp via aux-node/src/fleet_panes.ts (listPaneRows, capturePane: Page.captureScreenshot JPEG through PaneController.get(id).page, quality 40/25/12 until under 100k base64 chars, answer is a data URL in pane_op_result.text). They need no agent and take no lease. The Operation page reads them from GET /mission/api/minion-panes?node= and /minion-panes/frame?node=&pane_id= served by mission/src/canvasstate/minion_panes.ts, chained into handleCanvasState (api.ts). Because wire_ui_overlord.ts was not owned, createPaneRouter registers itself with setMinionPaneSource (same in-process pattern as pane_canvas.ts); the server shares one request per machine/pane for 400 ms so several screens cost one capture. Client: static/canvas-view.mjs createShotView polls every 1.5 s, one request in flight, only while the tab is visible and the card not minimized (visible() is checked each tick); operate.mjs loadMinionPanes reads /machines then the list every ~6 s (rows of an offline minion are kept, group labelled offline). Slot choice stays the D20/R44 canvas-state slot key node\0pane_id, so every screen follows. Snapshot for Agent Chat already worked over the route; added a fallback so a pane another agent opened on the minion is read with that agent's id. Ruled out: acting through panes.act screenshot (needs lease, ledgers every poll, own() blocks other agents' panes); SSE/streaming (poll is simpler). Watch out: pane_op_result rides terminal.out with no size cap in the schema beyond envelope limits, so keep frames small; E_TIMEOUT from remotePane is 30 s, so the page uses the machine list to say offline at once. Tests use a real HTTP server plus the real carrier and minion handler (aux-node/src/fleet_panes.test.ts), not a fake that accepts two shapes.
