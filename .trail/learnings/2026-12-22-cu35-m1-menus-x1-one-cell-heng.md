---
title: "cu35 m1 menus, x1 one cell per call, Store-app PID guard"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_8f485050
id: l-d0e20776
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/requests_apps.tsv
  - scripts/regress-desktop/selftest_apps.py
  - docs/v1.4.0/cu31/README.md
---

Decided: requests_apps.tsv m1 now clicks File, Edit and View (Windows 11 Notepad has no Format menu); x1 asks for one cell per step with no Enter key or line break so Kheira does not prompt on Enter. scripts/regress-desktop/driver.py run_nf skips PID-reuse check when window.process is ApplicationFrameHost/ApplicationFrameHost.exe (Store-app host). Verified with red-then-green tests in scripts/regress-desktop/selftest_apps.py (45 tests OK) and live nf23 on Ryzen (PASS, 10.13s). Watch out: docs/v1.4.0/cu31/README.md (step 3b) is outside owns: so it was not edited.
