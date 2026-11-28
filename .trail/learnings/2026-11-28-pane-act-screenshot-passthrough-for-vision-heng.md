---
title: pane.act screenshot passthrough for vision_analyze
author: Heng
date: 2026-11-28
branch: sf/trellis-harness/t_a9c84db5
id: l-9d33458b
scope: repo
status: active
src: agent
touches:
  - aux/packages/agent-runtime/src/loop.ts
  - aux/packages/aux-node/src/panes.test.ts
  - aux/packages/pane/src/controller/act.ts
  - aux/packages/pane/src/controller/observe.test.ts
  - core/internal/api/pane_tools.go
  - core/internal/api/pane_tools_test.go
  - schema/v1/core-api.json
  - aux/packages/pane/src/driver/actions.ts
---

Carried screenshot {media_type, base64} from PaneDriver.act (aux/packages/pane/src/driver/actions.ts) through PaneActor.stepRun StepOutcome (aux/packages/pane/src/controller/act.ts), capped at MAX_SCREENSHOT_BYTES (5 MiB) so base64+JSON stays under core paneMaxReply (8 MiB) and never writes image bytes to the ledger (only sha256 frame_hash via observed()). Core callPaneAux (core/internal/api/pane_tools.go) already returns json.RawMessage unchanged without stripping fields, and PaneActResult + schema/v1/core-api.json were updated via go run ./internal/api/gen. In agent-runtime (aux/packages/agent-runtime/src/loop.ts), visionBackend.screenshot also maps thrown E_NOT_FOUND from CorePaneHost.act to null so vision_analyze reports E_NOT_FOUND cleanly. No overlord->minion pane.act forwarding path exists yet; agent pane.act only reaches the local node PaneController.
