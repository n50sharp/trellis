---
title: "Windows core dials the aux pane pipe: an overlord agent got no pane tools"
author: Heng
date: 2026-11-26
branch: acloop
id: l-e233b3f5
scope: repo
status: active
src: agent
touches:
  - "core/internal/api/pane_tools.go#dialPane"
---

Live check on 0.9.15-ui: a mission step run by the overlord agent on ryzen reported Tool pane_list not found. agent-runtime probePaneHost asks the core pane.list; core api/pane_tools.go dialPane used the unix default /run/trellis/aux/pane.sock on Windows and answered named pipe needs Server.PaneDial, which nothing in trellisd sets, so the probe failed and the agent loop registered no pane tools (a Linux minion was fine: unix socket). Decided: platformPaneSocket() default is the aux pane pipe on Windows (pane_dial_windows.go, same name as aux-node panes.ts DEFAULT_WINDOWS_PANE_PIPE) and dialPane dials it with go-winio (dialPanePipe); Linux behavior is unchanged. Ruled out: setting Server.PaneDial in trellisd main (the pipe name would be duplicated there). Watch out: the windows test only compiles on Linux (GOOS=windows go vet); the live proof is an agent turn on ryzen listing pane tools.
