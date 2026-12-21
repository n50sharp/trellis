---
title: cu25 close-app closes a desktop window Kheira opened
author: Heng
date: 2026-12-21
branch: sf/trellis-harness/t_9dacbb03
cost: { minutes: 37, tokens: 183912 }
id: l-f86437f5
scope: repo
status: active
src: agent
touches:
  - aux/packages/aux-node/src/wire_ui_minion.ts
  - aux/packages/mission/src/openapp/minion.ts
  - aux/packages/mission/src/openapp/service.ts
  - aux/packages/pane/src/desktop/node.ts
  - docs/v1.4.0/cu25/red-run.txt
  - aux/packages/aux-node/src/r81_open_desktop.test.ts
  - aux/packages/mission/src/openapp/desktop.test.ts
  - aux/packages/mission/src/openapp/kheira_names.test.ts
  - aux/packages/pane/src/desktop/node.test.ts
  - docs/69-mission-apps.md
---

Decided: NodeDesktop.closeWindow (pane/src/desktop/node.ts) is the one place that decides a desktop window may be closed: only a row whose opener flag is true (Open app started the window now; a launch() answered as reused with no earlier row is opener false). The owner's own windows and reused windows are refused with code E_NOT_ALLOWED and never reach the helper. closed and already_closed drop the row; asks_to_save keeps window and row, and the minion turns it into E_ASKS_TO_SAVE (closeDesktopApp in mission/src/openapp/minion.ts). service.ts close() maps E_NOT_ALLOWED to 403 and E_ASKS_TO_SAVE to 409 in failure(), and on the main machine sends a desktop close through askLocalDesktop (same in-process minion as open) because askLocal is the browser pane controller. Ruled out: a new UiaErrorCode for the refusal (types.ts is outside this card; a plain coded Error is enough); writing a pane_closed ledger row for a desktop close (the web path gets it from the pane controller, the event fields for a desktop close are unspecified, so nothing is guessed). Watch out: the minion page route (aux-node/src/minion_pages.ts errorStatus) maps any code other than E_BAD_REQUEST and E_NOT_SUPPORTED to 502, so on that page a refusal or a save question is 502 with the right code and words, not 403/409. Not done: live gate on Ryzen after an install (open Calculator, close it through close-app); wire_services.ts line 141 comment and wire_services_apps.test.ts still say mission clean-up cannot close desktop windows (clean-up behaviour is unchanged by this card); docs/69-mission-apps.md and scripts/regress-desktop fixtures still describe the 501.
