---
title: "R113: explore pane list counts every add-on tab twice (A15 0 approvals)"
author: chiefengineer
date: 2026-12-05
branch: review/r113-stocktake
id: l-1844013a
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_learn.ts
  - aux/packages/mission/src/assist/explore_chat.ts
  - aux/packages/aux-node/src/panes.ts
---

FOUND (R113 review, read-only): wire_learn.ts explorePort.panes() returns ctl.list() + ext.list(), but ctl is the node pane controller that panes.ts withTabs (browser_ext.ts list = base + service.list()) already merged with the add-on tabs. Every add-on tab is listed twice (owner_opened false and true), so chooseExplorePane (explore_chat.ts) never gets named.length === 1 when the ask names the app; with 2+ owner apps it answers 'Which app should I explore?' and no approval card is made (e2e A15 FAIL 5 Dec, both runs). Reproduced with the real chooseExplorePane: duplicate rows -> say, deduped -> the add-on pane. 5353fbce (D107 name match) does not fix this: add-on rows always carry a title. WATCH OUT: any new consumer of paneController.list() already sees add-on tabs; never append ext.list() again. Fix for v1.0.7: drop ctl rows whose id ext.isExtId(), dedupe named by pane_id; test with the merged controller, not hand-made rows.
