---
title: cu31 nf01-nf37 fail-closed PID guard and live run
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_d0ef8c53
id: l-3f0e1d5c
scope: repo
status: active
replaces: l-354dcd77
src: agent
touches:
  - docs/v1.4.0/cu31/README.md
  - docs/v1.4.0/cu31/nf-run.log
  - docs/v1.4.0/cu31/nf-summary.json
  - docs/v1.4.0/cu31/nf01.json
  - docs/v1.4.0/cu31/nf02.json
  - docs/v1.4.0/cu31/nf03.json
  - docs/v1.4.0/cu31/nf04.json
  - docs/v1.4.0/cu31/nf05.json
  - docs/v1.4.0/cu31/nf06.json
  - docs/v1.4.0/cu31/nf07.json
---

Decided: scripts/regress-desktop/driver.py list_pids_nf() quotes the PowerShell command as a single SSH string so Windows cmd.exe does not split the pipe; previously unquoted args failed rc=255 ('Select-Object' is not recognized). run_nf() now fails closed when pids_before is None on an app row or a 200 reply lacks window.pid (pid_guard_failed=True, raw error in pid_error). nf04 (Blender 3.5) sets app='blender' so it force-closes before and after. Live run on Ryzen 1.4.3 (REGRESS_SSH_HOST=ryzen, 37 rows): 21 PASS, 16 FAIL, stopped=False; 30/30 app rows have non-null pid_before_count and rc=0 force-close before/after. Watch out: nf23 (Calculator) legitimately triggers REUSED_PID=49724 because ApplicationFrameHost stays running. nf24 (Google Earth Pro) returned 502 {'raw': ''} (NOT KNOWN if transient).
