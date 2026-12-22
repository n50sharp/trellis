---
title: A desktop full-test verdict is not proof of the path it names
author: Heng
date: 2026-12-22
branch: sf/trellis-harness/t_8d6ad565
cost: { minutes: 19, tokens: 238564 }
id: l-03ce6a9d
scope: repo
status: active
src: agent
touches:
  - docs/v1.4.0/cu36-fulltest-144-diagnose.md
  - scripts/regress-desktop/remote.sh
---

Decided (cu36): the three 1.4.4 full-test failures are split by cause, docs/v1.4.0/cu36-fulltest-144-diagnose.md; no product or test file changed. Proven: Paint stop is the test's own check (scripts/regress-desktop/remote.sh:195-201 wants the exe in System32, but helper/uia-helper.ps1:715-719 also starts the Store app). Excel x3: in Save As the File name box, Save and Cancel are reported as ControlType.Pane, so setvalue (uia-helper.ps1:515) is refused and the name stays Book1.xlsx; the dialog is not in TopWindows (uia-helper.ps1:470), so window {name:'Save As'} finds nothing; typing with no ref stays inside the named window (uia-helper.ps1:151-157). analyse.py:86-88 counts any act ask, so the 1.4.3 x3 PASS was the 'type 8 characters' ask and never reached Save. Google Earth g3: only the fail-closed ask for an unnamed spot (driver.ts:76) failed it. Ruled out: a 1.4.4 regression in these paths (the two release tars differ only in open-app naming and the plan-card prompt); the uia_stale lines as a cause (driver.ts:612 drops refs after each act, by design). Watch out: read the saved asks and steps before trusting a PASS. NOT proven: why the .NET UIA library shows classic Win32 controls as Pane, and whether Earth's globe is white on screen or only in PrintWindow (probes A and B in the doc, not run). Release tars in ~/trellis-demo/release-v<x>/ can be diffed to see what really shipped.
