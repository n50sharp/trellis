---
title: "v1.5.0 ax16: the pane and canvas sockets go beside the aux socket, as a folder hint"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_010ddfed
cost: { minutes: 17, tokens: 133294 }
id: l-8976faad
scope: repo
status: active
src: agent
touches:
  - schema/v1/aux-api.json
  - auxiliary/packages/aux-node/src/api.ts
  - auxiliary/packages/aux-node/src/main.ts
  - auxiliary/packages/aux-node/src/panes.ts
  - auxiliary/packages/aux-node/src/tailnet.ts
  - auxiliary/packages/canvas/src/server/config.ts
  - auxiliary/packages/canvas/src/server/index.ts
  - auxiliary/packages/cli/src/client.ts
  - auxiliary/packages/aux-node/src/main.test.ts
  - auxiliary/packages/aux-node/src/panes.test.ts
---

Decided: main.ts passes the served aux socket path to startPanes (PanesContext.auxSocketPath); panes.ts takes its folder and gives it to resolvePaneSocketPath(override, socketDir) and resolveCanvasSocketPath({socketDir}) (canvas/src/server/config.ts). The hint ranks below an explicit path, TRELLIS_PANE_SOCKET / TRELLIS_CANVAS_SOCKET and [canvas] socket. Why: the starter for a core before 1.5.0 (core/internal/release/starter.go) passes only --aux-socket in /run/trellis/aux, and that core dials the old folder. The trellis command (cli/src/client.ts resolveAuxSocket) uses the old aux.sock only while the new one does not exist and the old one does. Windows pipes ignore the hint.
Ruled out: passing the folder as an explicit path (it would beat the variable and the settings file, and a permission error would stop the start).
Watch out: on an Overlord, canvas prepareUnixSocket (canvas/src/server/index.ts) sets mode 0700 on the folder of the canvas socket, so a hand run as root with --aux-socket in a shared folder would change that folder's mode. startCanvasServer takes socketDir by an intersection type; it is not in CanvasServerOptions (types.ts). Not done here: core/cmd/trellisd/doctor_aux.go still defaults to /run/trellis/aux/aux.sock, and core/internal/sandbox/sandbox.go names /run/trellis/aux/. scripts/api_compat.py reads core-api.json only, so it does not check aux-api.json.
