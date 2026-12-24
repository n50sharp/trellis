---
title: "v1.5.0 ax3: the core finds the agent folders under auxiliary or aux, and ctl slot-dir tells the starter"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_2d700cf4
cost: { minutes: 60 }
id: l-e904d169
scope: repo
status: active
src: agent
touches:
  - core/internal/release/slots.go
  - core/internal/release/release.go
  - core/cmd/trellisd/ctl_ops.go
  - core/cmd/trellisd/serve_proc.go
  - core/cmd/trellisd/pane.go
  - core/internal/api/pane_tools.go
  - core/internal/api/pane_dial_other.go
  - core/internal/install/isolation.go
---

Decided: release.SlotsDir (core/internal/release/slots.go:26) is the one place that chooses between auxiliary and aux for the slots: auxiliary when it holds state.json, else aux when that holds state.json, else auxiliary. release.PlacesOf (slots.go:40) adds state, settings and sockets, each by its own rule; SystemPlaces (slots.go:50) is the same with the real parents, for a core's state dir. "Holds a file" for the settings folder means a file at any depth (holdsFile, slots.go:68), so an auxiliary folder with only an empty agents folder in it does not hide the old settings. A banned bundle is refused only while state.Current is set (release.go:317). trellisd ctl slot-dir (core/cmd/trellisd/ctl_ops.go:180) only reads and opens no ledger; --sh exits 2 on Windows.

Why ctl slot-dir --sh prints $TRELLIS_PANE_SOCKET when it is set (ctl_ops.go:217): the core dials that variable first (paneSocketPath, core/internal/api/pane_tools.go:173), and the starter exports what it is told, so the plain default would undo a socket set by hand. It reads its own environment, not the one of the running core.

Ruled out: a fixed /var/lib/trellis for the two dial defaults. They follow the parent of the core's own state dir (api Tail.StateDir), so tests use temp folders and a core with another state dir is not steered by the installed one. platformPaneSocket keeps no argument, because pane_dial_windows.go and pane_dial_test.go use it that way.

Watch out: (1) DefaultPaneSocket (pane_tools.go:25) is asked at every dial, but the canvas socket is computed once, in servePane (core/cmd/trellisd/pane.go:210): a folder move must run before servePane in runServe. (2) core/e2e/e2e008/harness_test.go:601 and core/e2e/e2e009/rig_test.go:111 read <relRoot>/aux/state.json right after NewManager on a fresh root; the file is now under auxiliary, so both rigs stop there until those lines ask ReadStatus or SlotsDir. Not changed here, and the go gate does not run them. (3) The dial defaults follow --state-dir, not a --release-root that points elsewhere. (4) install now imports release, so trellis-boot links SQLite through the ledger: 3.7 MB became 7.6 MB on linux/amd64. A small package that holds only SlotsDir would undo that. (5) backup, restore, doctor, the guard and the agent side still name the old folders.
