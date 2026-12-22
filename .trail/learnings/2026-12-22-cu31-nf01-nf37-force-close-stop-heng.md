---
title: "cu31: nf01-nf37 force-close stop and PID-reuse checks"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_d0ef8c53
id: l-354dcd77
scope: repo
status: active
replaces: l-01a7b313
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

Decided: scripts/regress-desktop/driver.py run_nf stops immediately and marks FAIL if forceclose_before or forceclose_after returns rc!=0, and marks a 200 row FAIL (reused_pid=True) if window.pid already existed after forceclose_before (via list_pids_nf). Ruled out: REGRESS_SSH_HOST=trellis-overlord-ryzen (port 22 refused); use REGRESS_SSH_HOST=ryzen with REGRESS_BASE=http://trellis-overlord-ryzen:4443. All 37 rows (nf01-nf37) ran live on Ryzen 1.4.3: 22 PASS, 15 FAIL, 0 force-close failures, 0 reused PIDs. Watch out: nf20 returned 502 raw empty once Earth was properly force-closed before the row; nf37 fails because System32\mspaint.exe is not on Ryzen. NOT done: cu29 is not installed on Ryzen yet, so 1.4.3 failures are expected baseline.
