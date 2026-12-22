---
title: "cu41: check focused control for IsPassword before unfocused type/key"
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_deec5f85
id: l-bc4999f5
scope: repo
status: active
src: agent
touches:
  - aux/packages/pane/src/desktop/driver.test.ts
  - aux/packages/pane/src/desktop/driver.ts
  - aux/packages/pane/src/desktop/fake.ts
  - aux/packages/pane/src/desktop/helper.test.ts
  - aux/packages/pane/src/desktop/helper.ts
  - aux/packages/pane/src/desktop/helper/uia-helper.ps1
  - aux/packages/pane/src/desktop/types.ts
---

Decided: checked IsPassword in helper/uia-helper.ps1 (FocusPasswordCheck) immediately before sending type/key without a point/ref in both SystemInput and InputAct so the check cannot race. Surfaced focusWarning through types.ts, helper.ts, and driver.ts when focus cannot be read. Added focused?: boolean to FakeNodeInit and checkFocusedPassword in fake.ts. Ruled out: checking only in driver.ts (would race with focus change before helper sends input) and raising an owner ask (explicitly out of scope). Watch out: FocusPasswordCheck falls back to AutomationElement.FromHandle when FocusedElement is null or outside the target window; click-then-type on foreground wraps the refusal message while preserving uia_not_supported.
