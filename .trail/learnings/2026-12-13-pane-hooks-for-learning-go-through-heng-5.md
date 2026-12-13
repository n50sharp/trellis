---
title: Pane hooks for learning go through PaneActor.use (final state)
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_2a641047
cost: { minutes: 22, tokens: 19728 }
id: l-5c53e54b
scope: repo
status: active
replaces: l-4cb3e474
src: agent
touches:
  - aux/packages/aux-node/src/learn_tool_access.ts
  - aux/packages/aux-node/src/testutil.ts
  - bench/explore-score/run-explore.mjs
---

Decided: a learning session that must look at, refuse or follow a pane's acts registers an ActInterceptor (pane/src/controller/act.ts: before / after / onSnapshot, registration order, dispose) with useActInterceptor(actor, i). Only the add-on watch hookActor (learn_agent_watch.ts) was converted; the explore-check, download refusal, feature capture and repair hooks still patch act by hand. wire_learn.ts was split into learn_tool_access.ts, learn_api_capture.ts, learn_agent_watch.ts and learn_trials.ts and re-exports every name it exported before (the last test in wire_learn.test.ts pins that list, including the two names bench/explore-score/run-explore.mjs destructures). The duck-typed typeof checks on BrowserExtService methods (status, isPaired, snapshot) are all GONE: aux-node/src/testutil.ts fakeExt now has status() and isPaired(), which the dead-tab test needed. Ruled out: pure PaneActor.use everywhere (the test stand-ins are plain objects with an own act; useActInterceptor falls back to one wrapper per stand-in). Watch out: NOT DONE, left for follow-up card N16c: learn_repair.ts hookRepair (had/prev/orig/wrapped/restore, should become useActInterceptor whose before() disposes itself when service.repairing() is off) and the ctl.open guard in learn_explore_port.ts (rawOpen/ownOpen). Card step 2 is therefore only partly met; the orchestrator accepted that on 13 Dec after review cycle 3 and moved the rest to N16c. bench/*.mjs load aux modules by path at run time: grep bench/ before moving or dropping an export.
