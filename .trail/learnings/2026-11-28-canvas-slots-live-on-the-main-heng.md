---
title: Canvas slots live on the main machine; agents place apps via pane_open canvas and canvas_show
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_8bc21fd0
cost: { minutes: 19, tokens: 271811 }
id: l-be710b3f
scope: repo
status: active
src: agent
touches:
  - schema/v1/events.json
  - aux/packages/tools/src/pane.ts
  - aux/packages/agent-runtime/src/pane-host.ts
  - aux/packages/mission/static/operate.mjs
  - aux/packages/mission/src/openapp/service.ts
  - aux/packages/mission/src/openapp/api.ts
  - aux/packages/aux-node/src/wire_ui_overlord.ts
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/pane/src/controller/pane.ts
  - core/internal/api/pane_tools.go
---

Decided: per-mission slot state (Main canvas / Canvas 2) and the owner's Open app rows live in aux/packages/mission/src/canvasstate (state.ts, api.ts), served at GET/POST /mission/api/missions/:id/canvas-state and stored in stateDir/canvas-state.json. Screens poll it every ~2 s with the last rev (answer {unchanged:true}); rev is a hash of the view, so agent panes (read live from the pane controller in wire_ui_overlord.ts mount canvas-state) change it without any store write. operate.mjs keeps sessionStorage only as the fallback when the endpoint is missing (canvasServer false), so old tests and sample mode still work. An agent's pane_open canvas (main|canvas2) goes tools/pane.ts -> agent-runtime/pane-host.ts -> core pane.open (Canvas field) -> aux-node panes.ts (stamp.in_canvas) and emits on pane_canvas.ts; wire_ui_overlord writes the SELECTED mission's slot. canvas_show is a sixth pane tool (core method pane.canvas_show, schema regenerated with go run ./internal/api/gen). Ledger: the existing tool-call records cover canvas_show; no new event kind because schema/v1/events.json and core/internal/events are outside this card. Chat sync: assist-panel.mjs idle poll (2 s) now merges lines it does not have by msg_id and adopts the server id of its own local- owner line; the POST reply push is skipped if a poll already brought it. Minion page: one canvas, kept in-memory in canvasstate/minion.ts (GET/POST /mission/api/minion/canvas in minionui/ui.ts), the agent's main slot sets it by pane id. Ruled out: SSE (a poll with rev is simpler and survives the shared proxy); a new ledger kind. Watch out: the Open app button is in each canvas header, NOT under Menu, so assist.ts PANE_HELP says so; ASSIST_PERSONA in aux-node/src/agent_profiles.ts was not touched (not owned), existing agents/*.toml are never rewritten anyway. The operate poll uses opts.canvasSetInterval, not opts.setInterval, because a test asserts every setInterval is cleared when the browser dialog closes.
