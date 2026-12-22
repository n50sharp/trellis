---
title: "cu41: check focused control for IsPassword and surface focus_warning"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_deec5f85
id: l-6ac47f8e
scope: repo
status: active
replaces: l-bc4999f5
src: agent
touches:
  - aux/packages/aux-node/src/panes.ts
  - aux/packages/pane/src/desktop/helper.test.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
---

Decided: checked IsPassword in aux/packages/pane/src/desktop/helper/uia-helper.ps1 (FocusPasswordCheck) immediately before sending type/key without a point/ref in both SystemInput and InputAct so the check cannot race. In the fallback path, guarded against $fallbackHwnd -eq $top because TrellisUiaInput.Focus returns the top window itself when no focused child is found; returning the warning avoids reading IsPassword=false from the window frame. Surfaced focusWarning through types.ts, helper.ts, driver.ts, and as focus_warning in aux/packages/aux-node/src/panes.ts (desktopRpc). Added focused?: boolean to FakeNodeInit and checkFocusedPassword in fake.ts. Watch out: the PowerShell fallback still covers HWND-backed children only; UIA-only elements inside a non-focused container window may still return the warning.
