---
title: "Exploring keeps a toggle's on/off state on both the add-on and the pane"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_e4995f71
cost: { minutes: 2, tokens: 69580 }
id: l-81ddeebf
scope: repo
status: active
replaces: l-4c2b0bad
src: agent
touches:
  - aux/packages/mission/src/learn/explore.test.ts
  - aux/packages/pane/src/driver/snapshot.test.ts
---

## Decided
A button's aria-pressed goes page -> snapshot -> exploring view, on two different roads. Add-on tabs: exploring rebuilds its view from the snapshot TEXT, so both elementFlags write 'pressed' / 'not pressed' and flagStates (mission/src/learn/explore.ts) parses the '(...)' group back. Plain panes (including the local minion): exploring takes the snapshot OBJECT (learn_explore_port.ts, learn_agent_watch.ts, learn_repair.ts cast driver.snapshot() to ExploreView), so pushNode in pane/src/driver/snapshot.ts copies checked, pressed, expanded and selected onto each RenderedRef. The off state must be carried too: deriveCheck (objective_nav.ts) only sees a switch when the state exists before and after. The add-on driver and the pane each have their own axTristate because browser-ext does not depend on pane.
## Tried and ruled out
Fixing only the text road: the pane stayed blind while its tests were green, because the gate rebuilt the pane view from text. The gate must feed deriveCheck what the real caller feeds it. Changing deriveCheck or appwide.ts.
## Watch out
A new state has to be added in two places: flagStates (a new flag word) and RenderedRef/pushNode. expanded and selected reach the view too, so an opening menu checks as a switch before the new-text rule. NOT done: on add-on tabs an unchecked box writes no flag, so ticking a plain checkbox is not seen there. The add-on version was not raised (manifest.json must equal CURRENT_EXT_VERSION in mission/src/browserext/service.ts; the release raises both, and the owner then reloads the add-on).
