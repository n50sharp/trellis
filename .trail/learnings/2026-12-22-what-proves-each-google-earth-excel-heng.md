---
title: "What proves each Google Earth, Excel and Notepad program request"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_3eee0e69
cost: { minutes: 3, tokens: 92081 }
id: l-5204a4e9
scope: repo
status: active
replaces: l-0c0a223f
src: agent
touches:
  - scripts/regress-desktop/requests_apps.tsv
  - scripts/regress-desktop/analyse.py
  - scripts/regress-desktop/driver.py
  - scripts/regress-desktop/remote.sh
  - scripts/regress-desktop/selftest_apps.py
---

## Decided
Every Google Earth, Excel and Notepad program request is proven by something the harness reads itself, because a reply can repeat the request or name a refusal and look right. This takes over from the cu12b lesson, which scored Excel from the reply alone, took the word "foreground" as a pass for Earth, and left the checker unchanged.
In the code (scripts/regress-desktop/requests_apps.tsv, terms explained at the top of analyse.py):
- x1, x2: the cells A1 to A4, read by `remote.sh uia read` through Excel's own object model (`^cell A1=12$`, `^cell A4=102 =SUM\(`). The reply must say the numbers too.
- x3, m2: the file in the scratch folder, fetched and read by read_saved in driver.py (file-cells, file-text), after a yes to its Save.
- g1: the 3D view is drawn, not one flat colour. g2, g3: the view also changed between two settled reads (settled_view in driver.py). Their ask column is denied: the owner has not said yes to Enter or real input in Google Earth, so a refused ask ends in ASKED_OK, not in a pass. g2 also wants a name or coordinates the request does not hold; g3 ends in CHECK_BY_EYE.
- m1: a step "used desktop program" that ended well, plus menu items named in the reply.

## Tried and ruled out
Reading cells or Notepad text from Kheira's own look: aux/packages/pane/src/desktop/snapshot.ts hides those values. That limit is only in Kheira's look, not in the harness's own read over ssh, so it is no reason to trust the reply.

## Watch out
Not enforced: that m1 used exactly one program call and really opened the three menus (step_done takes any one good step), and one act per ask in m2.
The pane name RenderWidgetWindow is real (the saved 1.4.3 g1 run has it). The 99% line between a flat and a drawn view, and the new reads as a whole, have not run live yet.
