---
title: "cu41: the unread-focus warning's way to the model"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_deec5f85
cost: { minutes: 1, tokens: 9777 }
id: l-b5b54a23
scope: repo
status: active
replaces: l-6ac47f8e
src: agent
touches:
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/tools/src/app_op.ts
  - aux/packages/pane/src/desktop/fake.ts
  - aux/packages/pane/src/desktop/driver.ts
---

Decided: the warning travels UiaInputResult.focusWarning (helper.ts) -> DesktopDriver result (driver.ts) -> focus_warning from desktopRpc (aux/packages/aux-node/src/panes.ts, which rebuilds the reply field by field and dropped it) -> the desktop_act answer text and details (aux/packages/tools/src/app_op.ts). core and agent-runtime/src/pane-host.ts pass the reply through unchanged. The check lives in the helper, not in driver.ts, so the focus cannot move between check and send.
Watch out: desktop_program (aux/packages/tools/src/desktop_program.ts) hands each act's text to the program, but its own answer lists no warnings, so the model sees it only if the program prints or returns it; not changed here (file outside the card). FakeUia in aux/packages/pane/src/desktop/fake.ts has its own refusal and a focusUnreadable switch, so driver and chain tests of the refusal pass even without the real check: only the PowerShell test proves the helper.
