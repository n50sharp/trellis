---
title: "What proves each Google Earth, Excel and program request"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_7a8865d9
cost: { minutes: 1, tokens: 3104 }
id: l-c12da099
scope: repo
status: active
replaces: l-5204a4e9
src: agent
touches:
  - scripts/regress-desktop/driver.py
  - aux/packages/pane/src/desktop/snapshot.ts
---

## Decided
Every request of requests_apps.tsv is proven by something the harness reads itself, whether or not the chat asked for anything. Columns are label, app, kind, expect, text (the old ask column is gone).
- x1, x2: cells A1 to A4 read by remote.sh uia read through Excel's object model; the reply must say the numbers too.
- x3, m2: the file in the scratch folder, fetched and read by read_saved (file-cells, file-text), with the asked content.
- g1: the 3D view is drawn, not one flat colour. g2, g3: the view also changed between two settled reads (settled_view in scripts/regress-desktop/driver.py); g2 also wants a name or coordinates the request does not hold; g3 ends in CHECK_BY_EYE. Their Enter and real mouse asks are answered yes.
- m1: a 'used desktop program' step that ended well, plus menu items named in the reply.

## Tried and ruled out
Reading cells or Notepad text from Kheira's own look: aux/packages/pane/src/desktop/snapshot.ts hides those values.

## Watch out
Not enforced: that m1 used exactly one program call and really opened the three menus, and one act per ask in m2. The 99% line between a flat and a drawn view has not run live.
