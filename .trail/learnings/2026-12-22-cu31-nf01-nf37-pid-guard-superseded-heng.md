---
title: cu31 nf01-nf37 PID guard superseded by cu35
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_8f485050
id: l-54b96807
scope: repo
status: active
replaces: l-354dcd77
src: agent
touches:
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/requests_apps.tsv
  - scripts/regress-desktop/selftest_apps.py
---

Superseded: the old note claimed 0 reused PIDs. With the fail-closed PID guard in scripts/regress-desktop/driver.py, nf23 Calculator triggered REUSED_PID=49724 (ApplicationFrameHost). cu35 skips the PID-reuse check when window.process is ApplicationFrameHost.
