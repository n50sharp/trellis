---
title: "One desktop test script runs both sets, and a missing app costs only its own rows"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_3eee0e69
cost: { minutes: 7, tokens: 4971 }
id: l-7d8ac824
scope: repo
status: active
replaces: l-f04e4348
src: agent
touches:
  - scripts/regress-desktop/run.sh
  - scripts/regress-desktop/remote.sh
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/analyse.py
---

## Decided
run.sh --set desktop|apps picks the request file for driver.py and analyse.py. An app that cannot start skips only its own rows, because one missing app used to stop requests that could run. This takes over from the first --set lesson, which stopped the set and used a guessed Google Earth id.
In the code (scripts/regress-desktop): run.sh asks `remote.sh apps` only about the apps of the chosen rows, writes a SKIP line and marks the rows NOT_RUN through `driver.py notrun`, so the run still fails. It stops only when no chosen row can run. APP_IDS in driver.py has Earth as 'desktop:google earth pro', the name given to open-app. analyse.py leaves out the picture and control criteria when the request file has no such rows; requests.tsv keeps them.

## Tried and ruled out
A separate run-apps.sh: it would copy every guard.

## Watch out
--only scores every row left out as NOT_RUN, so the run as a whole says FAIL; read the row you asked for.
Earth and Excel are not on PATH, so remote.sh apps also looks in Program Files and the App Paths registry key.
