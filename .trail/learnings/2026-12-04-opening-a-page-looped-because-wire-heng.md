---
title: "Opening a page looped because wire_learn set ctl.open on the proxy; EPIPE was the core link, not the add-on"
author: Heng
date: 2026-12-04
branch: sf/trellis-harness/t_ce525b32
cost: { minutes: 12, tokens: 151697 }
id: l-d4756c25
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.ts
  - aux/packages/aux-node/src/browser_ext_d80.test.ts
  - aux/packages/mission/src/browserext/service.ts
---

Decided: D80 root cause is wire_learn.ts (guardedOpen: rawOpen = ctl.open; ctl.open = guarded). ctl is the merged object (withDesktopPanes(scopePanesToMission(browser_ext panes(base)))). Those Proxies had no set trap, so the assignment landed on the raw LivePaneController, UNDER the ext proxy's own.open; own.open calls b.open (now guarded), guarded calls rawOpen (= own.open): endless, RangeError at browser_ext.ts b.open(rest). Fix in browser_ext.ts panes(): set/deleteProperty traps keep replaced own methods (open, list, snapshot, act...) in an overrides map on the proxy, never on the base; plus an AsyncLocalStorage re-entry guard so a second entry calls the opener the base had when wrapped. Agent pane_open waits for the add-on at most agentOpenWaitMs (8 s), not the 45 s Open app wait. D83/D86: the 'read EPIPE' on frame/action/nav is NOT the add-on websocket; it is SocketCoreApi.publish (panes.ts), one short http connection per publish to the core, dropped by the core. publish now retries once on EPIPE/ECONNRESET. browser_ext.ts routes all publishes through one link tracker: one 'link ... down' line, one 'back' line, frames only probed every linkProbeMs (2 s) while down. audit (ledger.append) is raced against ledgerTimeoutMs (10 s) so an act is never held by the core; service.act turns raw EPIPE/ECONNRESET text into a plain sentence. Ruled out: a persistent per-add-on socket to the core (SocketCoreApi.call also opens one connection per call; not changed, ledger.append is not safe to retry blindly); a global call timeout (approval waits are legitimately long). Watch out: any code that assigns to a method of the merged pane object must go through the proxies; do not add a set trap that stores non-method keys (controller fields like onModeGate must reach the base). The effibit01 cause of the core dropping connections was not found (no remote access).
