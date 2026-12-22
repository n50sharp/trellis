---
title: cu41 FocusPasswordCheck container guard and focus_warning in tools
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_deec5f85
id: l-dfc12847
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/helper.test.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/tools/src/app_op.test.ts
  - aux/packages/tools/src/app_op.ts
---

Hardened FocusPasswordCheck fallback in aux/packages/pane/src/desktop/helper/uia-helper.ps1:948 to require HasKeyboardFocus and reject container ControlTypes (Window, Pane, Group, Custom, Document) before trusting FromHandle(fallbackHwnd). Surfaced focus_warning in aux/packages/tools/src/app_op.ts:219,465-469 for both desktop_act and desktop_program (which delegates to computerUseAct). Added cu41 test in aux/packages/tools/src/app_op.test.ts and updated aux/packages/pane/src/desktop/helper.test.ts. Verified on Ryzen: pane 591/0, aux-node 1236/0, tools 347/0. Not done: separate red-run checkout on 5baccc5e and running FocusPasswordCheck directly inside PowerShell.
