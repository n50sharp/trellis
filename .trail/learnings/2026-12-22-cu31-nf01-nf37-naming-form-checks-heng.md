---
title: cu31 nf01-nf37 naming-form checks in driver.py
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_d0ef8c53
id: l-01a7b313
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/README.md
  - scripts/regress-desktop/driver.py
---

Decided: added NF_ROWS (nf01-nf34 from cu28-open-app-names-diagnose.md + Paint nf35-nf37) and run_nf() directly in scripts/regress-desktop/driver.py because requests_apps.tsv/remote.sh/selftest_apps.py are outside owns. Ruled out: changing product code or remote.sh forceclose (blender is force-closed via ssh powershell Stop-Process). Watch out: Ryzen 1.4.3 replies for nf30/nf31 use 'found no app called' and 'does not start' (fixed in driver.py); Paint nf35/nf36 pass 200 but nf37 System32 mspaint.exe returns 502; only 10 of 37 rows were run live in this turn (27 remaining rows implemented, not yet run).
