---
title: "Pane hooks for learning go through PaneActor.use, not by swapping actor.act"
author: Heng
date: 2026-12-13
branch: sf/trellis-harness/t_2a641047
cost: { minutes: 2, tokens: 13107 }
id: l-4cb3e474
scope: repo
status: active
replaces: l-c990f69c
src: agent
touches:
  - aux/packages/aux-node/src/learn_tool_access.ts
  - aux/packages/aux-node/src/wire_learn.test.ts
  - bench/explore-score/run-explore.mjs
---

## Decided
A learning session that must look at, refuse or follow a pane's acts registers an ActInterceptor (pane/src/controller/act.ts: before / after / onSnapshot, registration order, dispose) with useActInterceptor(actor, i). PaneActor runs the list itself, outside its busy section, so after() can make a follow-up act with call.act (the off-site bounce in learn_agent_watch.ts hookActor) without hitting controller_busy. onSnapshot comes from LookingDriver (a PaneDriver subclass), so every driver.snapshot() call feeds it, including learn_explore_port.ts and learnPanePort.view, exactly as the old own-property patch did.
wire_learn.ts was split into learn_tool_access.ts (pane port, tool client, approvals, add-on tab probe), learn_api_capture.ts (API capture, wireExploreReach, keepExploredReads), learn_agent_watch.ts (Watch/Learn + app_learn handler) and learn_trials.ts (arrival + new-skill test runs, TEST_RUN_MS). Each closure part is a create*() factory taking the wiring's options object (Pick<LearnWiringOptions,...>) plus the shared pieces. wire_learn.ts re-exports EVERY name it exported before the split, from all four modules; the last test in wire_learn.test.ts pins that list and the names bench/explore-score/run-explore.mjs destructures from wire_learn.ts.

## Tried and ruled out
- Pure PaneActor.use everywhere: the wire_learn*_test fakes are plain objects with an own act, and wire_learn_repair.test.ts asserts actor.act !== original during a hand-over. So useActInterceptor falls back to ONE act+snapshot wrapper per stand-in object (WeakMap list), put back with its last interceptor.
- Keeping the duck-typed typeof ext.status / isPaired / snapshot checks in learn_tool_access.ts because test add-on stand-ins lacked those methods: a fixture gap, not a product need (BrowserExtService requires all three). addonDisconnected and askTab now call them directly. notAnswering keeps its typeof ext.status check ONLY because aux-node/src/testutil.ts fakeExt (outside card t_2a641047) has no status and wire_learn_rx_review_t8abcdbbb.test.ts drives the dead-tab path with it; dropping it there gave 'ext.status is not a function' on Ryzen.
- Re-exporting only the names the TypeScript packages import: the first split did that and broke the explore-score bench (run-explore.mjs imports wireExploreReach and keepExploredReads through a dynamic imp(), which no type check sees). Hence the whole old surface stays exported.

## Watch out
- Next: add status/isPaired to aux-node/src/testutil.ts fakeExt, then drop the last typeof in notAnswering. Until then: testutil fakeExt has no status/isPaired. wire_learn.test.ts wraps it (createFakeExt adds addonConnected: connected, paired) and types its D108j stand-in with satisfies Pick<BrowserExtService, ...>. A new test that hands testutil fakeExt straight to createLearnWiring and reaches an error path (unknown pane, net capture start fails, tab not answering) gets a TypeError: add status/isPaired to fakeExt itself.
- learn_repair.ts (hookRepair) and learn_explore_port.ts (guardedOpen on ctl.open) still patch by hand: they were not in this card's owned files. Moving hookRepair to useActInterceptor is the next step; its before() should dispose itself when service.repairing() is off.
- On a stand-in, if another hook wrapped act on top of ours, the last dispose leaves our wrapper in place as a pass-through (same as the old 'someone wrapped on top' escape), now in one place in act.ts.
- Interceptor afters run last-registered first and only for interceptors whose before() passed; a refusing before() skips the act and later interceptors.
- bench/*.mjs files load aux modules by path at run time: grep bench/ before moving or dropping an export.
