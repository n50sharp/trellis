---
title: "X6 Edge gone: edgeNotRunningText and add-on connect/disconnect log"
author: Heng
date: 2026-12-11
branch: sf/trellis-harness/t_4211f0fc
id: l-243dcb3b
scope: repo
status: active
src: agent
touches:
  - aux/packages/mission/src/browserext/panelog.test.ts
---

Decided: BrowserExtService (mission/src/browserext/service.ts) logs 'browser add-on connected' at hello and 'browser add-on disconnected' in endSession when s.ws was connected (reason, browser, ext_version, tabs; no url/page text). browser_ext.ts exports edgeNotRunningText(machine, app?) and maps paired-but-disconnected open/attachApp/unavailable errors to E_UNAVAILABLE with that text while keeping 'not set up' when never paired. wire_learn.ts reuses edgeNotRunningText in notAnswering, openCapture, startWatchOnce, handlerRun, and explorePort.start/open when ext is disconnected. Ruled out: changing OPEN_TAB_NOT_CONNECTED / OPEN_TAB_ADDRESS_NOT_CONNECTED constants in service.ts (tested directly by browserext.test.ts and kheira_names.test.ts). Watch out for: aux/packages/mission/src/browserext/panelog.test.ts (from L1, not in X6 owns:) asserts records.length === 1 and records[0].msg === 'pane opened' on the shared logger, so adding 'browser add-on connected' to this.log breaks panelog.test.ts until panelog.test.ts filters by msg.
