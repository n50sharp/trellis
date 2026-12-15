---
title: "Exploring reads a toggle's on/off state from the snapshot text"
author: Heng
date: 2026-12-15
branch: sf/trellis-harness/t_e4995f71
cost: { minutes: 10, tokens: 106954 }
id: l-4c2b0bad
scope: repo
status: active
src: agent
touches:
  - aux/packages/browser-ext/src/snapshot_pressed.test.ts
  - aux/packages/mission/src/learn/explore.test.ts
  - aux/packages/pane/src/driver/snapshot.test.ts
  - aux/packages/browser-ext/src/debugger_driver.ts
  - aux/packages/browser-ext/src/snapshot.ts
---

Decided: a button's aria-pressed goes page -> snapshot line -> exploring view. The add-on driver (axTristate in browser-ext/src/debugger_driver.ts) and the pane capture (axTristate in pane/src/driver/snapshot.ts) read AX checked and pressed; both elementFlags write 'pressed' / 'not pressed'; flagStates in mission/src/learn/explore.ts parses the '(...)' group back into checked, pressed, expanded and selected. The off state must be written too: deriveCheck (objective_nav.ts) only sees a switch when the state exists both before and after. Chrome sends tristate values as the words "true"/"false", so the add-on never printed (checked) before this. The two axTristate copies exist because browser-ext has no dependency on pane.
Ruled out: assuming the card's one 'pressed' flag is enough (false->true stays invisible). Changing deriveCheck or appwide.ts.
Watch out: expanded and selected now reach the view as well, so a menu that opens (collapsed -> expanded) checks as a switch before the new-text rule. Any new flag word in elementFlags must be added to flagStates or it is dropped. The K23 gate tests in mission/src/learn/explore.test.ts run both real renderers.
NOT done: an unchecked box (checked false) still writes no flag, so ticking a plain checkbox is still not seen from the flags. The add-on version was not raised (manifest.json must equal CURRENT_EXT_VERSION in mission/src/browserext/service.ts; the release raises both).
