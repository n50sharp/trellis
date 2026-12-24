---
title: "v1.5.0 ax10: the Linux agent script asks the core for its folders and carries a hand-made machine's state along"
author: Heng
date: 2026-12-24
branch: sf/trellis-harness/t_7c0ddfbb
cost: { minutes: 60 }
id: l-7c0ddfb1
scope: repo
status: active
src: agent
touches:
  - docs/install/linux-agent-part.sh
  - docs/install/windows-agent-part.ps1
  - packaging/linux/postinst
  - scripts/regress-page-chat/remote.sh
  - scripts/test_agent_part.py
  - scripts/test_postinst.py
---

Decided. (1) docs/install/linux-agent-part.sh takes the slot, state and settings folder from `trellisd ctl slot-dir --sh` and the start file from `--starter`; it names no agent folder itself. (2) What the unit runs today is read from `systemctl show -p ExecStart`, as the core's own mover does (core/internal/release/move_linux.go readUnit), not from a fixed start file: a hand-made unit can name node itself. `given` reads --aux-state and --aux-config from that line or from the shell script it names. (3) Everything that can say no runs before the first `systemctl stop`: `check_given`, `must_move`, the browser download, the call for the start file. (4) After the stop, the folder renames, the start file and the unit follow each other directly. If the start file came first and the script died before the rename, the next run would see a start file that asks the core and leave the old state behind for good. (5) `must_move` also refuses a link, another disk (mv would copy, not rename) and an old folder that holds the core's folder or the other agent folder. (6) No flag to be found and the core's folder empty: `check_given` stops, because going on would start the agent on an empty state. (7) The wait at the end counts only a ready line written after this start (BEFORE): on a machine that already ran, the old line in aux.log made the script say "running" at once. (8) packaging/linux/postinst removes trellisd.lkg and its signature on `configure` only; on abort-upgrade the kept core stays.

Ruled out: reading the slot state file in the script when the core is older than 1.5.0 (such a core gives no folders, so the script stops); a fixed slot in scripts/regress-page-chat/remote.sh for old nodes: it asks `trellisd ctl slot-dir`, and a node with a core before 1.5.0 needs REGRESS_CLI_JS.

Watch out. (1) TRELLIS_ROOT goes in front of fixed paths only; the paths the core prints and those in an old start file are used as they are, so a stand-in trellisd must print full temp paths. (2) The text of the unit keeps ExecStart=/usr/local/sbin/trellis-aux-run without the prefix. (3) NOT handled: a systemd drop-in that sets ExecStart for trellis-aux.service stays and wins over the new unit; a state folder given only through the variable TRELLIS_AUX_STATE is not read (with an empty folder at the core the script stops, else it goes on). (4) Not run on a real machine: no systemd, no real core, no rename as root. (5) scripts/regress-page-chat/README.md still says REGRESS_CLI_JS defaults to the standard path, and docs/INSTALL-WINDOWS.md still tells people to run windows-agent-part.ps1 (card ax11).
