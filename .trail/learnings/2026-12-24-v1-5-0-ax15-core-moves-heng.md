---
title: "v1.5.0 ax15: the core moves the old agent folders on Linux by itself, at a start"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_133defed
cost: { minutes: 50 }
id: l-a15c7e42
scope: repo
status: active
src: agent
touches:
  - core/internal/release/move_linux.go
  - core/internal/release/move_other.go
  - core/internal/release/starter.go
  - core/cmd/trellisd/main.go
  - core/cmd/trellisd/ctl_ops.go
  - core/internal/events/events.go
  - schema/v1/events.json
---

Decided: release.MoveAgentFolders (core/internal/release/move_linux.go:55) checks C1 to C4 of docs/v1.5.0/ax13-linux-folders.md 5.4 in that order, so systemd is asked only when there is something to move, and the agent part is stopped only when nothing else blocks. runServe calls it right after the ledger and the listener are open (core/cmd/trellisd/main.go:540), before anything reads the slots. A folder tree with no file in it counts as an empty new name (holdsFile, slots.go). When only the first folder could be moved, the log says which one and the ledger event release.folders_moved lists it; the next start moves the rest and writes a second event.

Why release.StartAgentPart (main.go:707) runs just before the READY line and not after it: the listener is already open, After=trellis-boot.service makes systemd wait for READY anyway, and a start asked after READY could meet the `systemctl stop trellis-boot` of the upgrade guide. Requires= would then pull trellis-boot up again. The stop inside the start of trellis-boot does not block: systemd runs a stop job before a start job of a unit it is ordered after (job_compare in src/core/job.c, v255; read, not run).

Ruled out: remembering in the process that this core stopped the agent part (a core that dies would lose it); `--job-mode=fail` on the start (it would refuse the start while the stop job still runs, the case that must work); reading the start file from a fixed path (C3 takes ExecStart from `systemctl show`).

Watch out: (1) The two texts live in starter.go. linuxStarter14 must stay byte for byte what 1.4.x wrote, or no real machine moves; a changed LinuxStarter needs the mark line kept. (2) "No unit" lets the move go on, as the design says. The rigs core/e2e/e2e008/harness_test.go:772-792 and core/e2e/e2e009/rig_test.go:256-305 write /etc/trellis/aux BEFORE the first start of trellis-boot and make trellis-aux.service only later, so the core will rename their settings folder and their agent part then reads an empty /etc/trellis/aux. Section 5.8 of the design says the rigs are not touched; that is not so. Read, not run; the rigs are not changed here. (3) A unit that runs but is not enabled is stopped for the move and not started again. (4) A folder that is its own mount point cannot be renamed: every core start then stops the agent part, fails, says so and starts it again. (5) All waits of one start (20 s stop, 5 s per systemctl question) must stay below the 60 s that trellis-boot waits for READY (core/internal/boot/boot.go:55). (6) An unused old folder is named in the log only at a start that moves nothing.

Not done here: a run with a real systemd and a real agent part (the container case of card ax17), linux-agent-part.sh (ax10), docs/traces.md line 15, which does not name the new event yet.
