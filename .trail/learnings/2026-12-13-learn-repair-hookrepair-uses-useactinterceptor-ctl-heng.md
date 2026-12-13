---
title: learn_repair hookRepair uses useActInterceptor; ctl.open guard kept
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_b8363de3
id: l-1228f8a6
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/learn_repair.ts
  - aux/packages/pane/src/controller/act.ts
  - aux/packages/aux-node/src/learn_explore_port.ts
---

Decided: hookRepair (hook in aux/packages/aux-node/src/learn_repair.ts) now registers via useActInterceptor (aux/packages/pane/src/controller/act.ts) and shares bind/finishRepair with hookExtRepair (wrapExtAct). When service.repairing(paneId) turns off, before() calls release() to dispose the interceptor and stopRepair(paneId) without capturing a view; after() checks repairHooks.has(paneId) and the captured pre-act view before calling finishRepair. All manual had/prev/orig/wrapped/restore patching of actor.act in learn_repair.ts is gone. Ruled out / NOT done: converting ctl.open guard in aux/packages/aux-node/src/learn_explore_port.ts (rawOpen/ownOpen/guardedOpen) to an interceptor, because PaneActor only lives per open pane and hooks act/snapshot, while PaneController has no open hook or interceptor (and pane.ts is outside owns:); left in place with a one-line comment. Watch out: in useActInterceptor, a before() that calls release() and returns void still causes after() to run on that same in-flight call, so after() must gate on the recorded view and repairHooks.has(paneId). Also hookExtRepair still uses wrapExtAct for extension (x-*) tabs.
