---
title: cu31 nf01-nf37 superseded by live run and cu35
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_8f485050
id: l-93540689
scope: repo
status: active
replaces: l-01a7b313
src: agent
touches:
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/requests_apps.tsv
  - scripts/regress-desktop/selftest_apps.py
---

Superseded: the old note claimed only 10 of 37 rows ran live. All 37 rows ran live on Ryzen 1.4.3 in cu31 (21 PASS, 16 FAIL), and cu35 fixes the ApplicationFrameHost PID-reuse false FAIL for Store apps like nf23 Calculator in scripts/regress-desktop/driver.py.
