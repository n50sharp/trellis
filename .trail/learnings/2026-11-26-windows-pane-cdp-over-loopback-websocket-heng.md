---
title: "Windows pane CDP over loopback WebSocket, not io-pipes"
author: Heng
date: 2026-11-26
branch: sf/trellis-harness/t_a76d054c
cost: { minutes: 4, tokens: 72572 }
id: l-9152f632
scope: repo
status: active
src: agent
touches:
  - core/internal/pane/wrap_windows_test.go
  - core/internal/pane/pane_test.go
---

Cause: on effibit01 Chrome launched as the agent account with --remote-debugging-io-pipes=<h1>,<h2> never answered on the inherited pipe handles, so Target.getTargets timed out and every task ended app_crash. The handle-list launch in supervisor/launch_windows.go looked correct (inheritable, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, order inR,outW), and could not be proven live from Linux, so chose option (b). Decided: on Windows only, pane.buildArgvForOS emits --remote-debugging-port=0 --remote-debugging-address=127.0.0.1; WrapLaunch (wrap_windows.go) passes no ExtraFiles and starts bridgeCDP (pane/bridge.go), which polls <profile>/DevToolsActivePort (ParseDevToolsActivePort), dials the browser WebSocket and pumps NUL-framed messages to the same pipe pair proc/pane.go already holds, so proc and aux pane.cdp are untouched. WrapLaunch returns nil toClose because the bridge owns and closes inR/outW (proc closes toClose right after Launch). Linux stays on --remote-debugging-pipe. Ruled out: changing proc/pane.go (not owned, unnecessary). Watch out: the debug port is reachable by any local user on the box; the browser guid in the path is the only secret. Stale DevToolsActivePort is removed before launch. supervisor.ResolveExtraHandleArgs stays for other callers. Not proven live yet: ryzen must confirm a pane answers CDP.
