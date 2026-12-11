---
title: v1.1.2 L1 pane open/close info logging in BrowserExtService and minion_pages
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_875af554
id: l-dbccd1c7
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/minion_pages.ts
  - aux/packages/mission/src/browserext/service.ts
---

decided: BrowserExtService (mission/src/browserext/service.ts) and startMinionPages (aux-node/src/minion_pages.ts) each accept an optional Pick<Logger, 'info'> (defaulting to aux-sdk createLogger(), which writes structured JSON to stderr -> trellis-aux.log) and emit one info line with msg 'pane opened' / 'pane closed', pane_id, source (browser_ext|kheira), opened_by (owner|agent|mission|attached), closed_by (owner tab close|agent|api|restart), and safeOrigin(url) (origin only, empty string if unparseable).
ruled out: logging in minion_pages.ts openRealTab or real_browser branch of handleMinionOpenApp, because BrowserExtService already logs the browser_ext pane open and logging in both would double-log.
watch out: BrowserExtService.openTab queues { by, used } on Session.openByQueue so tab_attached attributes opened_by to owner/agent/mission while unprompted tab_attached attributes opened_by to 'attached'; dropTab reads tab.url before deleting from s.tabs so closed lines still have origin.
