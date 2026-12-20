---
title: "regress-desktop --set apps: one run.sh, two request files"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_c4e69f36
cost: { minutes: 8, tokens: 160037 }
id: l-f04e4348
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/README.md
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/remote.sh
  - scripts/regress-desktop/requests_apps.tsv
  - scripts/regress-desktop/run.sh
  - scripts/regress-desktop/selftest.py
  - scripts/regress-desktop/selftest_apps.py
  - docs/app-ops.md
---

Decided: run.sh --set desktop|apps (default desktop) picks the request file and passes it to driver.py (read_row(label, tsv), run.sh:driver call 4th arg) and analyse.py (2nd arg). APP_IDS (driver.py:41) gained earth=desktop:googleearth/'Google Earth Pro' and excel=desktop:excel/'Excel'; the ids follow docs/app-ops.md (program file name without .exe, lower case) with the two files cu12b found on Ryzen. THIS IS STILL A GUESS until a live run plans a mission with them. --dry-run (run.sh, after the guards and the --only check, before any ssh or node call) prints set, request file and labels. --only now STOPs on a label that is not in the chosen set (new in both sets; before it silently ran nothing). Apps preflight: remote.sh apps now reports earth and excel (file under Program Files, then the App Paths registry key; neither is on PATH, so Get-Command alone says NOT INSTALLED); run.sh requires 'notepad calculator paint' for desktop and 'earth excel notepad' for apps and names only the missing ones. analyse.py skips the 'known picture' and 'control run not scored' criteria when the request file has no picture or control row (has_pictures in the result); requests.tsv keeps them (test_desktop_set_still_fails_without_control_run). Ruled out: a separate run-apps.sh (would copy every guard); checking 'any NOT INSTALLED' for both sets (an Earth gap would stop the desktop set). Watch out: selftest.py SetFlagTest drives the real run.sh with a fake ssh/scp in front of PATH and a local node that answers 500 to POST, so it proves the order (guards, apps check, scratch, send, cleanup) but not the PowerShell: remote.sh apps was run read-only on Ryzen once (all five yes) and the script parses under pwsh. NOT DONE: the live g1 run on Ryzen (needs the orchestrator's go and Cheng away; a --only run scores the other seven labels NOT_RUN, so the run-level verdict is FAIL; read the g1 row).
