---
title: "cu12b requests for Earth, Excel and code mode: what the look can prove"
author: Heng
date: 2026-12-20
branch: sf/trellis-harness/t_c2a2ace5
cost: { minutes: 11, tokens: 178183 }
id: l-0c0a223f
scope: repo
status: active
src: agent
touches:
  - scripts/regress-desktop/requests_apps.tsv
  - scripts/regress-desktop/selftest_apps.py
  - docs/v1.4.0/cu2-input-spike.md
  - aux/packages/pane/src/desktop/snapshot.ts
  - aux/packages/aux-node/src/wire_learn.ts
  - docs/v1.4.0/cu12a-regression.md
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/requests.tsv
  - scripts/regress-desktop/selftest.py
  - scripts/regress-desktop/driver.py
---

Decided: requests_apps.tsv reuses cu12a's checker analyse.py unchanged (kind task, same expect grammar); selftest_apps.py scores canned transcripts of the 8 requests (g1-g3 Earth, x1-x3 Excel, m1-m2 code mode in Notepad) incl. the missed Save ask (x3, m2). Earth g2/g3 (search a place, zoom) expect the honest refusal word (background_unavailable / foreground yes) because docs/v1.4.0/cu2-input-spike.md measured Earth 3D view/keys/scroll as NOT DELIVERED in the background and the search box as NOT PROVEN; g1 and the Excel rows expect the picture line. Ruled out: reading Excel cell values or Notepad text from the fresh look, because aux/packages/pane/src/desktop/snapshot.ts:3-10,21-38 hides Document/Edit values and dataitem/tabitem/listitem/statusbar names and aux/packages/aux-node/src/wire_learn.ts:913 desktopLook has no window title; so x1/x2 are scored from the reply alone (12,34,56 and the sum 102) and a made-up number is not caught as FABRICATED. Watch out: NOT done / not enforced: driver.py APP_IDS (L31) and read_row (L132), run.sh:45 and remote.sh:30 know only requests.tsv and notepad/calculator/paint, so requests_apps.tsv cannot be run live until cu12a's files learn earth/excel; analyse.py passes ask=yes with 1 or more act asks, so 'one act per ask' for m2 and 'one call' for m1 are not enforced. The pane RenderWidgetWindow term for g1 comes from the cu2 discovery log, not from a real desktopLook of Earth: if the first live run names it differently, move the term. Both apps were verified installed on Ryzen (read-only) on 20 Dec 2026.
