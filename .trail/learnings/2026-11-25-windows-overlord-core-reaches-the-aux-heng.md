---
title: "Windows overlord: core reaches the aux canvas over the named pipe"
author: Heng
date: 2026-11-25
branch: main
id: l-58aafc84
scope: repo
status: active
src: agent
touches:
  - core/cmd/trellisd/pane.go
---

Decided: the /canvas/ and /mission/ reverse proxies dial aux through dialAux (auxdial_windows.go / auxdial_other.go). On Windows aux listens on the named pipe \\.\pipe\trellis-canvas (aux canvas config.ts DEFAULT_WINDOWS_CANVAS_PIPE) and Node cannot listen on AF_UNIX there, so a unix dial of /run/trellis/aux/canvas.sock left a Windows overlord with a 502 mission page; pane.go now defaults the canvas endpoint to that pipe on Windows and dialAux uses go-winio DialPipeContext (already linked via tailscale, no size change). Watch out: keep the core default and the aux default in step; a non-pipe path on Windows still dials AF_UNIX. Proven live on ryzen (overlord, demo 25 Nov): GET /mission/api/missions 200 through the front door.
