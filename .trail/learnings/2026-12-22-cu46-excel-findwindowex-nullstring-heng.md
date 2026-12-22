---
title: cu46 Excel FindWindowEx NullString
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_0d2536fe
id: l-64bb84e4
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/selftest_apps.py
  - scripts/regress-desktop/remote.sh
  - docs/v1.4.0/cu45/probe-20261223-earth-text.md
---

Decided: in scripts/regress-desktop/remote.sh:263, pass [NullString]::Value instead of $null for both FindWindowEx window-title arguments (XLDESK and EXCEL7). PowerShell coerces $null to an empty string for string parameters, so FindWindowEx matched only an empty title and always reported 'no workbook is open'. Guarded by test_findwindowex_any_title_never_passes_null in scripts/regress-desktop/selftest_apps.py. Watch out: g2 Earth scoring was dropped from cu46 (Google Earth offers Windows no text, probed on Ryzen in docs/v1.4.0/cu45/probe-20261223-earth-text.md).
