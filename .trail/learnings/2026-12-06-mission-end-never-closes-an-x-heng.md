---
title: Mission end never closes an x- tab even while the add-on reconnects
author: Heng
date: 2026-12-06
branch: main
id: l-c894b3f4
scope: repo
status: active
src: agent
touches:
  - "aux/packages/aux-node/src/wire_services.ts#paneAppHost"
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: paneAppHost.close and closeMission skip any id shaped x-<digits>- (isOwnerTabId), not only tabs in attachedUsed or in the add-on's list right now. On the real controller close(x-...) is releasePane: it DETACHES the owner's tab (browser_ext.ts panes().close). The old guard depended on attachedTabs() listing the tab, which is empty while the add-on link is down (and attachedUsed is empty after an aux restart). Ruled out for the 6 Dec 'archive closed God's Eye View' report: no archive path reaches close(x-): overlord archive skips isAttachedTabPane cards (missions.ts), the end push goes to closeMission which never collects x- ids (controller get(x-) is undefined) and skips them anyway; effibit01's own leftovers still listed the attached tab afterwards, so the tab most likely dropped and came back with the add-on link (endSession/dropTab), not by archive.
