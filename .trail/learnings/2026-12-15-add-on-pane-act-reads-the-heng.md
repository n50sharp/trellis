---
title: add-on pane_act reads the page itself
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_69d24a08
cost: { minutes: 10, tokens: 99595 }
id: l-6d921d4f
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/browser_ext.test.ts
  - aux/packages/aux-node/src/browser_ext.ts
---

Decided: the agent's pane host act() in aux-node/src/browser_ext.ts (createBrowserExt) takes ONE read after an add-on act that can change the page (click, type, key, scroll, select, navigate, batch once at its end; PAGE_CHANGING_KINDS) when the add-on answered without a snapshot, and returns it as r.snapshot (fenced, with url and title). pane.ts then does settle + PageViews.read, so the model gets the change line or 'nothing happened' like on every other pane (K25 cause 1). snapshot() and the act read share readTab (fence + extSnapshotTaps). A failed act (ok false) is read too; a read that fails keeps the act's own answer. wait and screenshot make no read. Ruled out: changing the add-on, service.act or pane.ts (not owned, and service.act is also what learned-skill runs and recording call, which must get no extra read); an explicit 'still attached' check (service.snapshot throws for a gone tab and the catch returns the act as is). Watch out: a silent add-on now costs one more request timeout per act (the read waits too); the D83 ledger test's fake add-on had to answer snapshot requests for that reason. A failed act with code timeout is read as well, because a navigate that did not open also has code timeout and the page is what the model needs. panes.test 'routes live.lease for ext- tabs' uses a fixed 80 ms wait and failed once under load on Ryzen, passed on rerun (not related).
